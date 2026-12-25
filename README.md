# Circle Video Downloader — Accountless Build

Version: 4.1.1

## Runtime access model

- The extension starts directly in its working interface.
- No extension account, email OTP, login, free trial, activation screen, subscription, or remote entitlement check is used.
- Video detection, download routing, the download queue, and asset downloads remain in the extension.
- There is no extension-imposed cap on simultaneous video files; every queued file starts as soon as it is admitted. Browser, device, network, and source-platform limits may still apply.
- Existing extension authentication/trial data is cleared when this updated build is installed.

## One-time purchase model

This build uses purchase-controlled distribution: collect a one-time payment at checkout, then provide the installable extension package to the customer. There is deliberately no in-extension purchase verification because the extension is designed to start working immediately without an account or activation step.

**Important:** anyone who obtains this ZIP can install and use it. The extension cannot distinguish a paying customer from someone who received a copied package. If public, unrestricted distribution is planned, payment enforcement would require a separate purchase-proof mechanism (for example, a one-time license token), which would add an activation step and is not included in this accountless build.

## Install in Brave

1. Extract the ZIP.
2. Open `brave://extensions`.
3. Enable **Developer mode**.
4. Select **Load unpacked**.
5. Choose the extracted `circle-downloader` folder.

The extension may still use the browser's existing session on Circle or an embedded video platform when the source video itself requires the viewer to be signed in. That is separate from an extension account.
