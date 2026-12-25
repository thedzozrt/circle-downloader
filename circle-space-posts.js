// Lists the videos of a Circle space's posts from Circle's own JSON API, for spaces whose overview
// renders no players.
//
// A posts space can use the "cards" layout (display_view: "cards"): a grid of thumbnails, with topic
// tabs on top. The cards hold no <media-theme>/<iframe>, so a DOM scan of the overview finds nothing.
// Clicking a card opens the post in a modal at /c/<space>/<post>.
//
// The community's web app reads the same data from same-origin endpoints (observed on a public
// community, 2026-11-01):
//   GET /internal_api/spaces/<id>                    -> { slug, display_view, post_type }
//   GET /internal_api/spaces/<id>/posts?per_page&page -> { has_next_page, records: [post] }
//   GET /internal_api/spaces/<id>/posts/<slug>        -> post
// post.tiptap_body.inline_attachments[] holds uploaded files (content_type video/*, url,
// video_variants.{original,hls}, image_variants.thumbnail, metadata.{width,height,duration}).
// post.tiptap_body.sgids_to_object_map holds embeds ({ type: 'embed', url, html, title }).
// The space id is on the page as data-circle-space-id. The content script runs on the community's
// origin, so these requests carry the member's session like the app's own requests.
// Loaded as a content script before content-enhanced-modular.js; no permissions.
(function (root) {
  const SPACE_ROUTE = /^\/c\/([^/?#]+)(?:\/([^/?#]+))?\/?$/i;
  // Second path segments that are space tabs, not post slugs.
  const NON_POST_SEGMENTS = new Set(['members', 'events', 'sections', 'lessons', 'about', 'chat', 'new', 'edit']);
  // Layouts whose overview shows posts without their players. "posts" is the feed layout, which the
  // DOM scan already covers; course spaces list lessons, not posts.
  const FEED_VIEW = 'posts';
  const PER_PAGE = 30;
  const MAX_PAGES = 20;
  const MAX_POST_FETCHES = 40;
  const CONCURRENCY = 4;
  const TIME_BUDGET_MS = 20000;

  async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        out[index] = await fn(items[index], index);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
  }

  function parseSpaceRoute(pathname) {
    const match = String(pathname || '').match(SPACE_ROUTE);
    if (!match) return null;
    const postSlug = match[2] && !NON_POST_SEGMENTS.has(match[2].toLowerCase()) ? decodeURIComponent(match[2]) : '';
    return { spaceSlug: decodeURIComponent(match[1]), postSlug };
  }

  function readSpaceIdFromDom(doc) {
    try {
      const el = doc?.querySelector?.('[data-circle-space-id]');
      const id = String(el?.getAttribute?.('data-circle-space-id') || '').trim();
      return /^\d+$/.test(id) ? id : '';
    } catch (_) {
      return '';
    }
  }

  function str(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function postPermalink(post, origin, fallbackSpaceSlug) {
    const spaceSlug = str(post?.space_slug) || fallbackSpaceSlug;
    const slug = str(post?.slug);
    if (!spaceSlug || !slug) return '';
    return `${origin}/c/${spaceSlug}/${slug}`;
  }

  function postTitle(post) {
    return str(post?.display_title) || str(post?.name) || 'Circle video';
  }

  function stripExtension(name) {
    return str(name).replace(/\.[a-z0-9]{2,5}$/i, '');
  }

  function iframeSrcFromHtml(html) {
    const match = String(html || '').match(/<iframe[^>]*\ssrc=["']([^"']+)["']/i);
    return match ? match[1].replace(/&amp;/g, '&') : '';
  }

  function youTubeId(url) {
    const match = String(url || '').match(/(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
    return match ? match[1] : '';
  }

  function vimeoId(url) {
    const match = String(url || '').match(/vimeo\.com\/(?:video\/|.*\/)?(\d{6,})/i);
    return match ? match[1] : '';
  }

  function embedAsset(embed, post, origin, spaceSlug) {
    const pageUrl = str(embed?.url);
    const frameSrc = iframeSrcFromHtml(embed?.html);
    const probe = `${pageUrl} ${frameSrc}`;
    const base = {
      type: 'video',
      title: postTitle(post),
      downloadUrl: '',
      src: '',
      poster: str(embed?.thumbnail_url),
      permalink: postPermalink(post, origin, spaceSlug),
      source: 'Circle space post embed',
      owner: str(post?.community_member?.name),
      width: Number(embed?.width || 0) || 0,
      height: Number(embed?.height || 0) || 0,
      duration: 0,
    };
    const yt = youTubeId(probe);
    if (yt) return { ...base, url: `https://www.youtube.com/watch?v=${yt}`, id: yt, platform: 'YouTube' };
    const vimeo = vimeoId(probe);
    if (vimeo) {
      // The player URL keeps the privacy hash (?h=...) that unlisted videos need.
      const playerUrl = /player\.vimeo\.com\/video\//i.test(frameSrc) ? frameSrc : `https://player.vimeo.com/video/${vimeo}`;
      return { ...base, url: playerUrl, id: vimeo, platform: 'Vimeo' };
    }
    const loom = probe.match(/loom\.com\/(?:share|embed)\/([a-f0-9]{16,})/i);
    if (loom) return { ...base, url: `https://www.loom.com/share/${loom[1]}`, id: loom[1], platform: 'Loom' };
    const wistia = probe.match(/(?:wistia\.(?:com|net)\/(?:medias|embed\/iframe)\/|wvideo=)([a-z0-9]{6,})/i);
    if (wistia) return { ...base, url: frameSrc || pageUrl, id: wistia[1], platform: 'Wistia' };
    return null;
  }

  // Video assets of one post, in the popup's asset shape (see extractCircleAssets).
  function videoAssetsFromPost(post, origin, spaceSlug = '') {
    const body = post?.tiptap_body;
    if (!body || typeof body !== 'object') return [];
    const files = [
      ...(Array.isArray(body.inline_attachments) ? body.inline_attachments : []),
      ...(Array.isArray(body.attachments) ? body.attachments : []),
    ].filter((file) => /^video\//i.test(str(file?.content_type)) && (str(file?.video_variants?.original) || str(file?.url)));

    const assets = [];
    const seen = new Set();
    const title = postTitle(post);
    for (const file of files) {
      const original = str(file.video_variants?.original) || str(file.url);
      if (seen.has(original)) continue;
      seen.add(original);
      const hls = str(file.video_variants?.hls);
      const meta = file.metadata && typeof file.metadata === 'object' ? file.metadata : {};
      const fileTitle = stripExtension(file.filename);
      assets.push({
        type: 'video',
        title: files.length > 1 && fileTitle ? `${title} - ${fileTitle}` : title,
        url: original,
        downloadUrl: original,
        src: hls || original,
        poster: str(file.image_variants?.thumbnail),
        permalink: postPermalink(post, origin, spaceSlug),
        source: 'Circle space post',
        owner: str(post?.community_member?.name),
        width: Number(meta.width || 0) || 0,
        height: Number(meta.height || 0) || 0,
        duration: Number(meta.duration || 0) || 0,
        id: original.split(/[?#]/)[0].split('/').pop() || String(post?.id || ''),
        platform: 'Circle',
      });
    }

    const objects = body.sgids_to_object_map && typeof body.sgids_to_object_map === 'object' ? Object.values(body.sgids_to_object_map) : [];
    for (const embed of objects) {
      if (str(embed?.type).toLowerCase() !== 'embed') continue;
      const asset = embedAsset(embed, post, origin, spaceSlug);
      if (!asset || seen.has(`${asset.platform}:${asset.id}`)) continue;
      seen.add(`${asset.platform}:${asset.id}`);
      assets.push(asset);
    }
    return assets;
  }

  // Key that matches the same video found by the DOM scan (media-theme downloadurl, iframe id).
  function videoKey(asset) {
    const platform = str(asset?.platform).toLowerCase();
    if (platform === 'youtube' || platform === 'vimeo' || platform === 'loom' || platform === 'wistia') {
      const id = str(asset?.id) || youTubeId(asset?.url) || vimeoId(asset?.url);
      if (id) return `${platform}:${id}`;
    }
    const url = str(asset?.downloadUrl) || str(asset?.url) || str(asset?.src);
    return url ? url.split(/[?#]/)[0] : '';
  }

  function hasPostBody(post) {
    return !!(post?.tiptap_body && typeof post.tiptap_body === 'object' && 'inline_attachments' in post.tiptap_body);
  }

  async function defaultFetchJson(url) {
    const response = await fetch(url, { credentials: 'include', headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response.json();
  }

  // Videos of the open post (modal or page) and, for non-feed layouts, of every post in the space.
  async function listSpaceVideos(options = {}) {
    const loc = options.location || root.location;
    const origin = String(options.origin || loc?.origin || '');
    const route = parseSpaceRoute(loc?.pathname);
    const result = { spaceId: '', displayView: '', enumerated: false, truncated: false, posts: 0, videos: [], errors: [] };
    if (!route || !origin) return result;
    const fetchJson = options.fetchJson || defaultFetchJson;
    const api = (path) => fetchJson(`${origin}/internal_api${path}`);
    const maxPages = Number(options.maxPages || MAX_PAGES);
    const perPage = Number(options.perPage || PER_PAGE);
    const deadline = Date.now() + Number(options.timeBudgetMs || TIME_BUDGET_MS);

    let spaceId = readSpaceIdFromDom(options.document || root.document);
    if (!spaceId) {
      // No space element on the page (for example a post opened from the home feed): look the slug
      // up in the community's space list.
      for (let page = 1; page <= 10 && !spaceId; page += 1) {
        let data = null;
        try {
          data = await api(`/spaces?include_sidebar=true&per_page=100&page=${page}`);
        } catch (error) {
          result.errors.push(String(error?.message || error));
          break;
        }
        const records = Array.isArray(data) ? data : (Array.isArray(data?.records) ? data.records : []);
        const match = records.find((space) => str(space?.slug) === route.spaceSlug);
        if (match && /^\d+$/.test(String(match.id))) spaceId = String(match.id);
        if (Array.isArray(data) || !data?.has_next_page) break;
      }
    }
    if (!spaceId) return result;
    result.spaceId = spaceId;

    let space = null;
    try {
      space = await api(`/spaces/${spaceId}`);
    } catch (error) {
      result.errors.push(String(error?.message || error));
      return result;
    }
    // A stale data-circle-space-id from another space: never list the wrong space.
    if (str(space?.slug) && str(space.slug) !== route.spaceSlug) return result;
    result.displayView = str(space?.display_view);
    const spaceSlug = str(space?.slug) || route.spaceSlug;

    const seen = new Set();
    const add = (assets) => {
      for (const asset of assets) {
        const key = videoKey(asset);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        result.videos.push(asset);
      }
    };

    if (route.postSlug) {
      try {
        add(videoAssetsFromPost(await api(`/spaces/${spaceId}/posts/${encodeURIComponent(route.postSlug)}`), origin, spaceSlug));
      } catch (error) {
        result.errors.push(String(error?.message || error));
      }
    }

    const listable = result.displayView && result.displayView !== FEED_VIEW && str(space?.post_type) !== 'course';
    if (!listable) return result;
    result.enumerated = true;

    // A list page takes Circle about 1.5 s to build, so pages after the first are fetched a few at a
    // time (the first page's count gives the total), within an overall time budget.
    const listPage = async (page) => {
      if (Date.now() > deadline) { result.truncated = true; return null; }
      try {
        return await api(`/spaces/${spaceId}/posts?per_page=${perPage}&page=${page}`);
      } catch (error) {
        result.errors.push(String(error?.message || error));
        return null;
      }
    };
    const first = await listPage(1);
    const pages = [first];
    const total = Number(first?.count);
    if (first?.has_next_page && Number.isFinite(total) && total > 0) {
      const lastPage = Math.min(maxPages, Math.ceil(total / perPage));
      if (Math.ceil(total / perPage) > maxPages) result.truncated = true;
      const rest = await mapLimit(Array.from({ length: Math.max(0, lastPage - 1) }, (_, i) => i + 2), CONCURRENCY, listPage);
      pages.push(...rest);
    } else {
      // No total in the reply: follow has_next_page one page at a time.
      for (let page = 2, data = first; data?.has_next_page && (data.records || []).length; page += 1) {
        if (page > maxPages) { result.truncated = true; break; }
        data = await listPage(page);
        pages.push(data);
      }
    }

    const records = pages.flatMap((data) => (Array.isArray(data?.records) ? data.records : []));
    result.posts = records.length;
    // List records normally carry the post body. Fetch a post only when a rich-text (tiptap) post
    // came without one; legacy "trix" posts have no tiptap body to read.
    const needsBody = (post) => !hasPostBody(post) && str(post?.slug) && str(post?.editor || 'tiptap') === 'tiptap';
    const missing = records.filter(needsBody).slice(0, MAX_POST_FETCHES);
    const full = new Map();
    await mapLimit(missing, CONCURRENCY, async (post) => {
      if (Date.now() > deadline) { result.truncated = true; return; }
      try {
        full.set(post, await api(`/spaces/${spaceId}/posts/${encodeURIComponent(post.slug)}`));
      } catch (error) {
        result.errors.push(String(error?.message || error));
      }
    });
    for (const record of records) add(videoAssetsFromPost(full.get(record) || record, origin, spaceSlug));
    return result;
  }

  root.SerpCircleSpacePosts = { parseSpaceRoute, readSpaceIdFromDom, videoAssetsFromPost, videoKey, listSpaceVideos };
})(typeof globalThis !== 'undefined' ? globalThis : this);
