# WhatsApp Contact Exporter

A Manifest V3 Chromium extension that automatically scans the contact picker in WhatsApp Web and exports readable contact names and phone numbers as vCard 3.0.

## What it does

1. Opens **New chat**.
2. Scrolls through the contact picker and records contact names, including entries that were never messaged.
3. Searches for each recorded name, opens the matching contact, opens the conversation header's **Contact info** pane, and reads the phone number(s) displayed there.
4. Merges entries with exactly matching names into one vCard, with distinct phone numbers as multiple `TEL` properties.
5. Skips contacts where no phone number can be read.
6. Downloads a `.vcf` file with `FN`, `N`, and `TEL` properties using vCard 3.0.

The process is automatic after pressing **Start automatic export**. You do not need to scroll or click individual contacts. Keep the WhatsApp Web tab open while it runs; the popup can be closed.

## Install

1. Extract the ZIP to a folder.
2. Open `chrome://extensions` in Chrome, Edge, Brave, or another Chromium browser.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select the extracted folder containing `manifest.json`.
5. Open or reload `https://web.whatsapp.com/` and sign in.
6. Select the extension and press **Start automatic export**.

## Permissions

- `activeTab` and `scripting`: start the page-side automation in the active WhatsApp tab.
- `storage`: retain export progress while the popup is closed.
- `debugger`: send browser-level mouse and keyboard input because WhatsApp Web may ignore synthetic DOM clicks.
- `https://web.whatsapp.com/*`: limit page access to WhatsApp Web.

The extension does not send contacts to a server. Names and numbers are read locally from the WhatsApp Web interface and written to the downloaded file.

## Important limitations

WhatsApp Web is a changing application, not a stable public automation API. The contact picker and Contact info pane can change their DOM structure without notice. This build uses several DOM signals and exact-name checks, but it has not been validated against every WhatsApp Web release or account configuration.

Only phone numbers actually exposed in the visible Contact info pane or related rendered contact attributes can be exported. It cannot recover a number that WhatsApp does not show to the logged-in account.

The extension may show Chrome's debugger-attachment notice while it is running. This is expected because browser-level input is used for navigation.

## Output rules

- vCard version: `3.0`
- One vCard per exact contact name (`FN`)
- Multiple distinct phone numbers for the same exact name become multiple `TEL` entries
- Contacts with no readable phone number are omitted
- No email addresses, photos, notes, or other profile fields are exported
