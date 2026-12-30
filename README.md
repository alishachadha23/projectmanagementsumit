# Progress demo

Reads messages titled **Progress Report of the Day** from two WhatsApp groups, turns them into a table with Claude, and updates a Google Sheet.

It is read-only on WhatsApp. Other chats and other messages in the groups are not stored.

## Put it on Render

1. Create a **private** GitHub repository and upload everything in this folder.
2. In Render: **New > Blueprint**, choose the repository.
3. Enter the values Render asks for:
   - `APP_PASSWORD`: a password you make up, 10 characters or more
   - `ANTHROPIC_API_KEY`: a new Claude key
   - `GOOGLE_SHEET_ID` and `GOOGLE_SERVICE_ACCOUNT_JSON`: the Sheet can wait; type `-` for now
4. Open the web address Render gives you and log in.
5. **Setup > Try a message** to check Claude.
6. **Setup > WhatsApp**: scan the QR code, or get a code to type on the phone. Both groups should show "Found".

The group names must match WhatsApp. To change them, edit `WHATSAPP_GROUPS` in Render, separated by commas.

## Google Sheet

1. In Google Cloud, turn on the **Google Sheets API** and create a **service account** with a JSON key.
2. Share the Sheet with the service account's email as **Editor**.
3. `GOOGLE_SHEET_ID` is the long part of the Sheet's address between `/d/` and `/edit`. Paste the whole key file into `GOOGLE_SERVICE_ACCOUNT_JSON`.

The app makes two tabs, **Daily progress** and **Work items**. After 8 PM a site with no message shows "No report".

## Good to know

- This uses an unofficial WhatsApp connection. WhatsApp can ban the number. Use a spare one if you can.
- To stop: WhatsApp > Linked devices > remove it, then suspend the service in Render.
- Wages are an estimate: workers in the message × the average daily wage you set.
- Only the message text is read, not photos.
