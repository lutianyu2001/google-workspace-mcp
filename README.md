# Google Docs, Sheets, Slides, Drive, Gmail & Calendar MCP Server

[![MCP Toplist](https://mcptoplist.com/badge/glama%2Fa-bonus%2Fgoogle-docs-mcp.svg)](https://mcptoplist.com/server/glama%2Fa-bonus%2Fgoogle-docs-mcp)

![Demo Animation](assets/google.docs.mcp.1.gif)

Connect Claude Desktop, Cursor, or any MCP client to your Google Docs, Google Sheets, Google Slides, Google Drive, Gmail, and Google Calendar.

---

## Quick Start

### 1. Create a Google Cloud OAuth Client

1. Go to the [Google Cloud Console](https://console.cloud.google.com/)
2. Create or select a project
3. Enable the **Google Docs API**, **Google Sheets API**, **Google Slides API**, **Google Drive API**, **Gmail API**, and **Google Calendar API**
4. Configure the consent screen in the **Google Auth platform** (audience External, your email as a test user, and the scopes for Docs, Sheets, Drive, `gmail.modify` and `calendar.events`; Slides uses the Drive scope)
5. Create an **OAuth client ID** (Desktop app type)
6. Copy the **Client ID** and **Client Secret** from the confirmation screen

> Need more detail? See [step-by-step instructions](#google-cloud-setup-details) at the bottom of this page.

### 2. Authorize

```bash
GOOGLE_CLIENT_ID="your-client-id" \
GOOGLE_CLIENT_SECRET="your-client-secret" \
npx -y @tianyulu/google-workspace-mcp auth
```

This prints a URL for Google authorization (press `c` to copy it to your clipboard over OSC 52). After you approve, the refresh token is saved to `~/.config/google-docs-mcp/token.json`.

**On a headless server or over SSH**, open the URL in a browser on any other device. After you approve, the browser goes to a `http://localhost:<port>/?...` page that will not load there; copy that full address from the address bar, paste it into the terminal running `auth` and press Enter.

This step can be left out: a server started without a saved authorization hands the URL to your MCP client on the first tool call (see [Authorizing From a Conversation](#authorizing-from-a-conversation)).

### 3. Add to Your MCP Client

**Claude Desktop / Cursor / Windsurf:**

```json
{
  "mcpServers": {
    "google-docs": {
      "command": "npx",
      "args": ["-y", "@tianyulu/google-workspace-mcp"],
      "env": {
        "GOOGLE_CLIENT_ID": "your-client-id",
        "GOOGLE_CLIENT_SECRET": "your-client-secret"
      }
    }
  }
}
```

The server starts automatically when your MCP client needs it.

### Remote Deployment (Cloud Run)

Deploy once for your team -- no local installs required. The server uses MCP OAuth 2.1 so your MCP client handles authentication automatically.

```bash
gcloud run deploy google-docs-mcp \
  --source . \
  --region europe-west3 \
  --port 8080 \
  --allow-unauthenticated \
  --set-env-vars "^|^MCP_TRANSPORT=httpStream|BASE_URL=https://your-service.run.app|GOOGLE_CLIENT_ID=...|GOOGLE_CLIENT_SECRET=...|TOKEN_STORE=firestore|JWT_SIGNING_KEY=your-secret-key"
```

Then each user just adds the URL to their MCP client -- no npx, no tokens, no local setup:

```json
{
  "mcpServers": {
    "google-docs": {
      "type": "streamableHttp",
      "url": "https://your-service.run.app/mcp"
    }
  }
}
```

Your MCP client will prompt for Google sign-in on first connection. See [Remote Deployment](#remote-deployment) for details.

---

## What Can It Do?

Tools across Google Docs, Sheets, Slides, and Drive. The changes they make can go through [a separate account](#a-separate-account-for-changes), so that version history tells them from your own.

### Google Docs

| Tool                          | Description                                                        |
| ----------------------------- | ------------------------------------------------------------------ |
| `readDocument`                | Read content as plain text, JSON, or markdown                      |
| `appendText`                  | Append text to a document                                          |
| `insertText`                  | Insert text at a specific position                                 |
| `deleteRange`                 | Remove content by index range                                      |
| `modifyText`                  | Replace, prepend, or transform text in a document                  |
| `findAndReplace`              | Find and replace text across a document                            |
| `findElement`                 | Locate text (with index ranges) or list paragraphs/tables in a tab |
| `findSectionsByHeading`       | Find sections by their heading, with their ranges                  |
| `listTabs`                    | List all tabs in a multi-tab document                              |
| `addTab`                      | Add a new tab to a document                                        |
| `renameTab`                   | Rename a document tab                                              |
| `deleteTab`                   | Delete a tab and the tabs nested in it                             |
| `replaceDocumentWithMarkdown` | Replace entire document content from markdown                      |
| `replaceRangeWithMarkdown`    | Replace a specific range with markdown content                     |
| `appendMarkdown`              | Append markdown-formatted content                                  |
| `applyTextStyle`              | Bold, italic, colors, font size, links                             |
| `batchApplyTextStyle`         | Apply text styles to many ranges in one call                       |
| `applyParagraphStyle`         | Alignment, spacing, indentation                                    |
| `insertTable`                 | Create an empty table                                              |
| `insertTableWithData`         | Create a table pre-filled with data                                |
| `appendDocumentTableRows`     | Append rows to an existing table                                   |
| `listDocumentTables`          | List tables with the IDs the other table tools take                |
| `getTableStructure`           | Read the rows, columns and cell text of a table                    |
| `replaceTableRowData`         | Replace the text of a table row, keeping its formatting            |
| `deleteTableRows`             | Delete table rows                                                  |
| `cloneTable`                  | Copy a table with its formatting to another place                  |
| `updateTableCellStyle`        | Cell background, alignment, padding, borders                       |
| `updateTableBorders`          | Borders around a range of cells                                    |
| `updateTableColumnWidth`      | Set column widths                                                  |
| `updateTableRowStyle`         | Minimum row height, pinned header rows                             |
| `insertPageBreak`             | Insert page breaks                                                 |
| `insertSectionBreak`          | Insert section break (NEXT_PAGE or CONTINUOUS)                     |
| `updateSectionStyle`          | Update section style: flip orientation, margins                    |
| `insertImage`                 | Insert images from URLs or local files                             |
| `insertDateChip`              | Insert a date chip                                                 |
| `insertPerson`                | Insert a person chip by email address                              |
| `insertRichLink`              | Insert a chip linking to a Google file or event                    |
| `listSmartChips`              | List date, person and link chips                                   |

A local image goes into the Drive folder `MCP temporary images`, open to anyone with its link, while Google copies it into the file, and is then deleted. If it cannot be deleted, the link is closed and the answer says so.

### Comments

| Tool             | Description                            |
| ---------------- | -------------------------------------- |
| `listComments`   | View all comments with author and date |
| `getComment`     | Get a specific comment with replies    |
| `addComment`     | Create a comment anchored to text      |
| `replyToComment` | Reply to an existing comment           |
| `resolveComment` | Mark a comment as resolved             |
| `deleteComment`  | Remove a comment                       |

### Suggestions

Write tools accept `suggestMode: true` to apply edits as pending suggestions
for review instead of direct edits (requires Node 22+; `googleapis@184`).

| Tool                | Description                                          |
| ------------------- | ---------------------------------------------------- |
| `listSuggestions`   | View pending suggestions with author, date, and IDs  |
| `manageSuggestions` | Accept, reject, or delete pending suggestion threads |

### Google Sheets

| Tool                          | Description                                                           |
| ----------------------------- | --------------------------------------------------------------------- |
| `readSpreadsheet`             | Read data from a range (A1 notation)                                  |
| `writeSpreadsheet`            | Write data to a range                                                 |
| `batchWrite`                  | Write to multiple ranges in one call                                  |
| `appendRows`                  | Add rows to a sheet                                                   |
| `clearRange`                  | Clear cell values                                                     |
| `insertRows`                  | Insert empty rows, shifting rows below down                           |
| `deleteRows`                  | Delete rows, shifting rows below up                                   |
| `createSpreadsheet`           | Create a new spreadsheet                                              |
| `addSheet`                    | Add a sheet/tab                                                       |
| `deleteSheet`                 | Remove a sheet/tab                                                    |
| `duplicateSheet`              | Duplicate a sheet within the same spreadsheet                         |
| `copySheetTo`                 | Copy a sheet into another spreadsheet                                 |
| `renameSheet`                 | Rename a sheet/tab                                                    |
| `getSpreadsheetInfo`          | Get metadata and sheet list                                           |
| `listSpreadsheets`            | Find spreadsheets                                                     |
| `formatCells`                 | Bold, colors, alignment, vertical alignment, wrap strategy on ranges  |
| `copyFormatting`              | Copy formatting from one range to another                             |
| `readCellFormat`              | Read formatting details of a cell range                               |
| `setCellBorders`              | Set per-side borders (top/bottom/left/right/inner) with style & color |
| `freezeRowsAndColumns`        | Pin header rows/columns                                               |
| `setDropdownValidation`       | Add/remove dropdown lists on cells                                    |
| `setColumnWidths`             | Set column widths in pixels                                           |
| `setRowHeights`               | Set row heights in pixels                                             |
| `autoResizeColumns`           | Auto-fit column widths to content                                     |
| `autoResizeRows`              | Auto-fit row heights to content                                       |
| `protectRange`                | Lock a range or entire sheet (warning-only or fully locked)           |
| `addConditionalFormatting`    | Add a conditional formatting rule                                     |
| `getConditionalFormatting`    | List conditional formatting rules with their index (JSON)             |
| `deleteConditionalFormatting` | Delete conditional formatting rules by index                          |
| `groupRows`                   | Group rows for collapsible sections                                   |
| `ungroupAllRows`              | Remove all row groupings                                              |
| `createSheetsComment`         | Create a spreadsheet comment, optionally with a direct cell link      |
| `listSheetsComments`          | List comments, optionally of a sheet, rows, a cell or a range         |
| `getSheetsComment`            | Get a comment with its replies                                        |
| `replyToSheetsComment`        | Reply to a comment                                                    |
| `resolveSheetsComment`        | Mark a comment as resolved                                            |
| `deleteSheetsComment`         | Delete a comment and its replies                                      |
| `createSheetsCellNote`        | Create a native cell note attached to a cell or range                 |
| `insertChart`                 | Create a chart from data                                              |
| `deleteChart`                 | Remove a chart                                                        |

### Google Sheets Tables

| Tool               | Description                                    |
| ------------------ | ---------------------------------------------- |
| `createTable`      | Create a new named table with column types     |
| `listTables`       | List all tables in a spreadsheet or sheet      |
| `getTable`         | Get detailed table metadata by name or ID      |
| `deleteTable`      | Delete a table (optionally clear data)         |
| `updateTableRange` | Modify table dimensions (add/remove rows/cols) |
| `appendTableRows`  | Append rows to a table (table-aware insertion) |

### Google Slides

| Tool                      | Description                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------- |
| `createPresentation`      | Create a presentation, optionally in a folder                                                     |
| `readPresentation`        | Read slides as short text: elements with their IDs and positions, tables, speaker notes           |
| `getSlideThumbnail`       | See a slide as an image                                                                           |
| `addSlides`               | Add slides and fill their layout's title, subtitle and body, with speaker notes                   |
| `arrangeSlides`           | Move or duplicate slides                                                                          |
| `editSlideText`           | Replace the text of a shape, a table cell or speaker notes, or a text wherever it occurs          |
| `styleSlideText`          | Font, color, links, alignment, spacing, bullets                                                   |
| `addSlideElement`         | Add a text box or another shape, an image (PNG, JPEG, GIF; from a URL or a local file) or a table |
| `placeSlideElement`       | Move or resize an element                                                                         |
| `deleteSlideObjects`      | Delete slides or elements                                                                         |
| `batchUpdatePresentation` | Send any other request of the Slides API as it is                                                 |

To copy, move, rename, share, export or delete a presentation, use the Google Drive tools. The comment tools above, all but `addComment`, take a presentation's ID too.

### Google Drive

| Tool                         | Description                                     |
| ---------------------------- | ----------------------------------------------- |
| `listDocuments`              | List documents, optionally filtered by date     |
| `searchDocuments`            | Search by name or content                       |
| `getDocumentInfo`            | Get document metadata                           |
| `createDocument`             | Create a new document                           |
| `createDocumentFromTemplate` | Create from an existing template                |
| `createFolder`               | Create a folder                                 |
| `listFolderContents`         | List folder contents                            |
| `getFolderInfo`              | Get folder metadata                             |
| `moveFile`                   | Move a file to another folder                   |
| `copyFile`                   | Duplicate a file                                |
| `renameFile`                 | Rename a file                                   |
| `deleteFile`                 | Move to trash or permanently delete             |
| `listDriveFiles`             | List any file type in Drive with filters        |
| `searchDriveFiles`           | Search all Drive files by name or content       |
| `downloadFile`               | Download a file's content                       |
| `createMarkdownFile`         | Create a native Markdown (.md) file             |
| `readMarkdownFile`           | Read a native .md file's raw source             |
| `updateMarkdownFile`         | Replace or append a .md file's raw source       |
| `setFilePermission`          | Share a file or folder with someone, or by link |

### Gmail

| Tool                        | Description                                                                                                                 |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `listMessages`              | List or search messages using Gmail query syntax (`is:unread`, `from:`, `newer_than:`, etc.)                                |
| `getMessage`                | Fetch a single message with decoded headers, plain-text body, HTML body, and attachment metadata                            |
| `downloadMessageAttachment` | Save one attachment of a message to a local file (stdio mode, inside `GOOGLE_DOCS_MCP_DOWNLOAD_ROOTS`, which must be set)   |
| `sendEmail`                 | Send a plain-text email. Supports cc/bcc and threaded replies via `replyToMessageId`                                        |
| `trashMessage`              | Move a message to Trash (reversible, same as clicking Delete in the Gmail UI)                                               |
| `modifyMessageLabels`       | Add or remove labels on a message — use to star, archive (remove `INBOX`), mark read (remove `UNREAD`)                      |
| `listLabels`                | List all system and custom labels with their IDs                                                                            |
| `createDraft`               | Compose a draft instead of sending immediately — for compose/review/send workflows                                          |
| `listDrafts`                | List existing drafts with recipient, subject, and snippet                                                                   |
| `getDraft`                  | Fetch a single draft with full headers and body                                                                             |
| `updateDraft`               | Replace the contents of an existing draft (full replace, not patch)                                                         |
| `sendDraft`                 | Send an existing draft by ID                                                                                                |
| `deleteDraft`               | Permanently delete a draft (not moved to Trash — gone)                                                                      |
| `triageInbox`               | **Composite:** fetch unread messages with content + heuristic flags (newsletter, meeting, action) for one-shot inbox triage |

### Google Calendar

| Tool            | Description                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------------- |
| `listEvents`    | List or search events with `q`, `timeMin`, `timeMax`, `maxResults` (defaults to primary calendar)  |
| `createEvent`   | Create an event with title, start/end, description, location, attendees, optional Google Meet link |
| `updateEvent`   | PATCH-style update — only the fields you pass change. Use to reschedule, retitle, change attendees |
| `deleteEvent`   | Permanently delete an event. Optional `sendUpdates` emails cancellations to attendees              |
| `quickAddEvent` | Natural-language event creation: `"Lunch with Sarah tomorrow 12pm"` — Google parses the rest       |

### Apps Script

Automate the automation: create and edit the Apps Script behind a Doc or Sheet — `onEdit` triggers, custom menus, scheduled jobs — instead of telling the user to paste code into the editor by hand.

| Tool                      | Description                                                                                                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `createAppsScriptProject` | Create a project, optionally **bound** to a Doc/Sheet/Slides/Form via `parentId`, and write its initial files in the same call      |
| `getAppsScriptContent`    | Read a project's files — pass `includeSource: false` for a quick listing, or `versionNumber` to read a saved version                |
| `updateAppsScriptContent` | Write files. `merge` (default) replaces same-named files and keeps the rest; `replace` makes the project exactly the files you pass |

**Requires two things beyond the usual setup:**

1. The Apps Script API must be enabled **per Google account** at <https://script.google.com/home/usersettings> — it is off by default, and a 403 with "Apps Script API" in the message means this step was missed.
2. The `script.projects` scope, which is included in `SCOPES`. Existing installs must re-authorize once to pick it up.

---

## Usage Examples

### Google Docs

```
"Read document ABC123 as markdown"
"Append 'Meeting notes for today' to document ABC123"
"Make the text 'Important' bold and red in document ABC123"
"Replace the entire document with this markdown: # Title\n\nNew content here"
"Insert a 3x4 table at index 50 in document ABC123"
```

### Google Sheets

```
"Read range A1:D10 from spreadsheet XYZ789"
"Write [[Name, Score], [Alice, 95], [Bob, 87]] to range A1 in spreadsheet XYZ789"
"Create a new spreadsheet titled 'Q1 Report'"
"Format row 1 as bold with a light blue background in spreadsheet XYZ789"
"Freeze the first row in spreadsheet XYZ789"
"Add a dropdown with options [Open, In Progress, Done] to range C2:C100"
"Create a table named 'Tasks' in range A1:D10 with columns: Task (TEXT), Status (DROPDOWN: 'Not Started','In Progress','Done'), Priority (NUMBER)"
"Add a medium solid border around A1:D10 in spreadsheet XYZ789"
"Protect the header row so collaborators can't accidentally edit it"
"Auto-fit row heights for rows 2–50 after wrapping text"
```

### Google Slides

```
"Make a presentation 'Q1 Review' with a title slide and three slides from document ABC123, with speaker notes"
"Show me slide 4 of presentation PQR456 and fix whatever overlaps"
"Copy presentation PQR456 and replace {{client}} with 'Acme' everywhere"
"Move slide 7 to the front and delete slide 3"
```

### Google Drive

```
"List my 10 most recent Google Docs"
"Search for documents containing 'project proposal'"
"Create a folder called 'Meeting Notes' and move document ABC123 into it"
```

### Gmail

```
"Show me my 20 most recent unread emails"
"Search Gmail for messages from alice@example.com in the last 7 days"
"Read the full body of message ID 18c3f4a2b1d9"
"Send an email to bob@example.com with the subject 'Weekly update' and this body..."
"Reply to message 18c3f4a2b1d9 with 'Thanks, confirmed.'"
"Star message 18c3f4a2b1d9 and archive it"
"Move message 18c3f4a2b1d9 to Trash"
"List all my Gmail labels"
"Draft a reply to that email but don't send it yet — let me review first"
"Show me my drafts, then send the one to bob@"
"Triage my unread inbox: tell me which 20 emails need attention and which are noise"
```

### Google Calendar

```
"What's on my calendar this week?"
"Create an event titled 'Project review' tomorrow from 2pm to 3pm Pacific time"
"Quick add: lunch with Alex Friday 12:30"
"Reschedule event abc123 to next Monday at 10am"
"Delete the 'Standup' event tomorrow"
"List all events on my calendar between April 15 and April 22"
"Schedule a 30-minute meeting with bob@example.com next Wednesday at 11am with a Google Meet link"
```

### Markdown Workflow

The server supports a full round-trip markdown workflow:

1. Read a document as markdown: `readDocument` with `format='markdown'`
2. Edit the markdown locally
3. Push changes back: `replaceDocumentWithMarkdown`

Supported: headings, bold, italic, strikethrough, underline (`<u>text</u>`), links, bullet/numbered lists, tables, code blocks, horizontal rules.

Content written from markdown is styled by the markdown alone, not by the text it replaces or stands next to, and the surrounding text keeps its own style. A plain paragraph inserted in the middle of an existing paragraph becomes part of it.

### Live Docs Verification

The repository includes an opt-in live integration test for `cloneTable` against the real Google Docs API. It is skipped by default.

Requirements:

- valid `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
- an authorized token already stored via `npx -y @tianyulu/google-workspace-mcp auth`

Run it with:

```bash
GOOGLE_DOCS_LIVE_TESTS=1 npm run test:live:docs
```

This test creates temporary source/target Google Docs, verifies `cloneTable`, and then deletes the test files.

---

## Remote Deployment

Deploy the server centrally on Google Cloud Run (or any container host) so your team can use it without local installs. The server uses **MCP OAuth 2.1** with FastMCP's built-in `GoogleProvider` -- MCP clients handle the auth flow automatically.

Visit the server root URL (`/`) for setup instructions and a ready-to-copy client config.

### Environment Variables

| Variable                         | Description                                                                                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCP_TRANSPORT`                  | Set to `httpStream` to enable remote mode (default: `stdio`)                                                                                                                                |
| `BASE_URL`                       | Public URL of the deployed server (required for OAuth redirects)                                                                                                                            |
| `GOOGLE_CLIENT_ID`               | OAuth client ID (Web application type)                                                                                                                                                      |
| `GOOGLE_CLIENT_SECRET`           | OAuth client secret                                                                                                                                                                         |
| `MCP_TOOL_GROUPS`                | Optional comma-separated tool groups to register: `docs`, `drive`, `sheets`, `slides`, `utils`, `gmail`, `calendar`, `script`, or `all`                                                     |
| `ALLOWED_DOMAINS`                | Comma-separated list of allowed Google Workspace domains (optional)                                                                                                                         |
| `PORT`                           | HTTP port (default: `8080`)                                                                                                                                                                 |
| `TOKEN_STORE`                    | Set to `firestore` for persistent token storage (default: in-memory)                                                                                                                        |
| `JWT_SIGNING_KEY`                | Fixed signing key so tokens survive restarts (auto-generated if not set)                                                                                                                    |
| `REFRESH_TOKEN_TTL`              | Refresh token lifetime in seconds (default: `2592000` / 30 days)                                                                                                                            |
| `GCLOUD_PROJECT`                 | GCP project ID for Firestore (required when `TOKEN_STORE=firestore`)                                                                                                                        |
| `MCP_STATELESS`                  | Set to `true` for serverless deployments (Cloud Run, etc.) — disables session tracking to survive scale-to-zero                                                                             |
| `GOOGLE_DOCS_MCP_DOWNLOAD_ROOTS` | Where `downloadFile` and `downloadMessageAttachment` may write in stdio mode, delimited by `:` (`;` on Windows). `downloadFile` defaults to cwd; unset disables `downloadMessageAttachment` |
| `GMAIL_ATTACHMENT_ROOTS`         | Directories Gmail drafts may attach files from in stdio mode, delimited by `:` (`;` on Windows). Unset disables attachments                                                                 |

### Setup

1. Create a GCP project and enable the Docs, Sheets, Slides, and Drive APIs
2. Create an OAuth client (**Web application** type, not Desktop)
3. Set the authorized redirect URI to `{BASE_URL}/oauth/callback`
4. Deploy to Cloud Run:

```bash
gcloud run deploy google-docs-mcp \
  --source . \
  --region europe-west3 \
  --port 8080 \
  --allow-unauthenticated \
  --set-env-vars "^|^MCP_TRANSPORT=httpStream|BASE_URL=https://your-service.run.app|ALLOWED_DOMAINS=yourdomain.com|GOOGLE_CLIENT_ID=...|GOOGLE_CLIENT_SECRET=...|TOKEN_STORE=firestore|JWT_SIGNING_KEY=your-secret-key"
```

> **Note:** The `^|^` prefix changes the env var delimiter from `,` to `|` because `ALLOWED_DOMAINS` contains commas.

### How It Works

- By default, OAuth sessions are stored in memory and lost on restart
- For production, set `TOKEN_STORE=firestore` and `JWT_SIGNING_KEY` for persistent auth across deploys and cold starts
- On serverless platforms (Cloud Run, etc.), set `MCP_STATELESS=true` — MCP sessions are held in memory, so scale-to-zero wipes them. Stateless mode disables session tracking entirely; each request authenticates independently via the JWT/Firestore token flow
- `ALLOWED_DOMAINS` restricts access to specific Google Workspace domains
- Access tokens refresh automatically; inactive sessions expire after 30 days
- Users can revoke access at any time via [Google Account permissions](https://myaccount.google.com/permissions)

### Updating Your Deployment

Merging changes to `main` does **not** automatically update your Cloud Run service. Each deployment is independent — you need to redeploy manually when you want new features or fixes.

**To update:**

1. Pull the latest code:

   ```bash
   git pull origin main
   ```

2. Redeploy to Cloud Run:
   ```bash
   gcloud run deploy your-service-name --source . --region your-region
   ```
   Your existing environment variables are preserved — no need to pass `--set-env-vars` again.

**When to redeploy:**

- **Bug fixes and security patches** — redeploy as soon as possible
- **New features** — redeploy at your convenience
- **Breaking changes** — check the release notes before redeploying

You can check your current version against the latest release on the [releases page](https://github.com/lutianyu2001/google-workspace-mcp/releases).

---

## Authentication Options

### OAuth (Default)

Pass your Google Cloud OAuth client credentials as environment variables:

| Variable               | Description                                   |
| ---------------------- | --------------------------------------------- |
| `GOOGLE_CLIENT_ID`     | OAuth client ID from Google Cloud Console     |
| `GOOGLE_CLIENT_SECRET` | OAuth client secret from Google Cloud Console |

### Authorizing From a Conversation

When a tool call finds the local (stdio) server without a usable authorization, because none was saved or because Google rejected the saved one (revoked, expired or replaced), the call is answered with the authorization URL in place of a result, and your MCP client shows it to you. Open the URL in a browser on any device and approve; it is also sent to the clipboard of the terminal your MCP client runs in (OSC 52), where the terminal allows that:

- **Browser on the machine the server runs on:** the authorization completes by itself. Ask for the same thing again.
- **Browser on another device:** the browser goes to a `http://localhost:<port>/?...` page that will not load there. Copy that full address from the address bar and paste it into the conversation; the client passes it to the `completeAuthorization` tool and makes the call again.

A URL can be used for 15 minutes; a call made after that gets a new one. An authorization made meanwhile with the `auth` command is picked up at the next call, without restarting the server.

To be told in some other way that the server needs you, set a login command. It runs through the shell once each time an authorization attempt starts:

| Variable                        | Description                                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GOOGLE_MCP_LOGIN_COMMAND`      | Command to run when an authorization attempt starts                                                |
| `GOOGLE_MCP_LOGIN_WAIT_SECONDS` | How long the tool call waits for the command and the authorization before answering (default `60`) |

The command finds the attempt in its environment:

| Variable                       | Description                                               |
| ------------------------------ | --------------------------------------------------------- |
| `GOOGLE_MCP_AUTH_URL`          | The authorization URL                                     |
| `GOOGLE_MCP_AUTH_REDIRECT_URI` | The `http://localhost:<port>` address Google redirects to |
| `GOOGLE_MCP_AUTH_REASON`       | Why an authorization is needed                            |

For example, `xdg-open "$GOOGLE_MCP_AUTH_URL"` opens the URL on the desktop of the machine the server runs on, and `curl -d "$GOOGLE_MCP_AUTH_URL" https://ntfy.sh/<TOPIC>` sends it to your phone. When the authorization completes while the tool call still waits, the call goes through; otherwise it is answered with the URL as above, and with the command's output when the command failed.

### A Separate Account for Changes

One account is enough. With an optional second one, the editor account, what the server changes carries that account's name in version history, comments, Drive activity and calendar events. Your own account does the reading.

Like your own account, it only has to log in:

|                           | In a conversation           | In a terminal                                             |
| ------------------------- | --------------------------- | --------------------------------------------------------- |
| Add, or switch to another | "Add an editor account"     | `npx @tianyulu/google-workspace-mcp auth editor`          |
| Remove                    | "Remove the editor account" | `npx @tianyulu/google-workspace-mcp auth editor --remove` |

Log in to your own account first. Give the second one a name you will recognize in version history. If your app is in testing, add the second address as a test user. The login holds for this machine; on another one, log in there too.

| Action                                                           | Account                                     |
| ---------------------------------------------------------------- | ------------------------------------------- |
| Reading, and everything in Gmail                                 | Yours                                       |
| Creating or copying a file                                       | Yours, so that you own it                   |
| Content (also of new files), comments, renaming, moving, sharing | Editor                                      |
| Calendar events                                                  | Editor, once the calendar is shared with it |
| Deleting a file you own                                          | Yours                                       |

- **Files:** a file the editor account cannot edit is first shared with it, without a notification email. Others with access to the file can see that account in its sharing settings. Folders are never shared automatically.
- **Calendar:** share it with the editor account in Google Calendar, with the permission "Make changes to events".
- **Exceptions:** a change the editor account cannot make is made by yours, and the answer says so and why.

Works only with the local (stdio) server and OAuth. Files and calendars stay shared after the account is removed.

### Service Account (Enterprise)

For Google Workspace with domain-wide delegation:

| Variable                  | Description                                 |
| ------------------------- | ------------------------------------------- |
| `SERVICE_ACCOUNT_PATH`    | Path to the service account JSON key file   |
| `GOOGLE_IMPERSONATE_USER` | Email of the user to impersonate (optional) |

```json
{
  "mcpServers": {
    "google-docs": {
      "command": "npx",
      "args": ["-y", "@tianyulu/google-workspace-mcp"],
      "env": {
        "SERVICE_ACCOUNT_PATH": "/path/to/service-account-key.json",
        "GOOGLE_IMPERSONATE_USER": "user@yourdomain.com"
      }
    }
  }
}
```

### Token Storage

OAuth refresh tokens are stored in `~/.config/google-docs-mcp/token.json` (respects `XDG_CONFIG_HOME`). That of the editor account is in `editor-token.json` beside it. OAuth client IDs and client secrets are not stored in the token file. To re-authorize, run the `auth` command again or delete the token file.

### Multiple Google Accounts

Set `GOOGLE_MCP_PROFILE` to store tokens in a profile-specific subdirectory. This allows using different Google accounts for different projects:

| Variable             | Description                                        |
| -------------------- | -------------------------------------------------- |
| `GOOGLE_MCP_PROFILE` | Profile name for isolated token storage (optional) |

```json
{
  "mcpServers": {
    "google-docs": {
      "command": "npx",
      "args": ["-y", "@tianyulu/google-workspace-mcp"],
      "env": {
        "GOOGLE_CLIENT_ID": "...",
        "GOOGLE_CLIENT_SECRET": "...",
        "GOOGLE_MCP_PROFILE": "work"
      }
    }
  }
}
```

Tokens are stored per profile:

```
~/.config/google-docs-mcp/
├── token.json              # default (no profile)
├── work/token.json         # GOOGLE_MCP_PROFILE=work
├── personal/token.json     # GOOGLE_MCP_PROFILE=personal
```

Without `GOOGLE_MCP_PROFILE`, behavior is unchanged.

---

## Known Limitations

- **Sheets comment anchoring:** API-created spreadsheet comments can store anchor metadata, but Google Workspace editors treat Drive API anchors as unanchored comments. Use `createSheetsComment` with `includeCellLink=true` for a clickable link to the target cell, or `createSheetsCellNote` when the review text must be attached to the cell itself.
- **Comment resolution:** Resolved status may not persist in the Google Docs UI.
- **Converted documents:** Docs converted from Word may not support all API operations.
- **Markdown images:** Not yet supported in the markdown-to-Docs conversion.
- **Markdown round trip:** Reading a document as markdown and writing it back loses section breaks, horizontal rules and inline styles in table cells, as well as a style that markdown cannot mark where it stands, such as bold and strikethrough together inside a word.
- **Deeply nested lists:** Lists with 3+ nesting levels may have formatting quirks.
- **Gmail hard delete:** `trashMessage` moves messages to Trash (reversible). Permanent deletion requires the broader `https://mail.google.com/` scope and is not exposed in v0.1.
- **Gmail attachment downloads:** `downloadMessageAttachment` saves one attachment per call and only in stdio mode. There is no bulk download yet.
- **Gmail HTML email send:** `sendEmail` sends plain-text only. For HTML bodies, paste HTML into the `body` field — it will be delivered as text, not rendered.
- **Calendar scope:** `calendar.events` permits event CRUD on existing calendars but cannot create or delete entire calendars themselves.
- **Apps Script API is off by default:** every account must enable it once at <https://script.google.com/home/usersettings>. The tools cannot turn it on for you.
- **Apps Script deployments:** the tools edit project source. Creating versions, deployments and installable triggers is not exposed yet — simple triggers such as `onEdit` and `onOpen` work without any of that.
- **Calendar recurring events:** `updateEvent` and `deleteEvent` modify the entire recurring series unless you target a specific instance ID returned by `listEvents` with `singleEvents=true`.

## Troubleshooting

- **Server won't start:**
  - Verify `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set in the `env` block of your MCP config.
  - The server exits at startup, with a `FATAL:` message on stderr, when it finds no credentials at all (neither both
    variables, nor `SERVICE_ACCOUNT_PATH`, nor a `credentials.json`), or when the variables still hold the example
    values `your-client-id` / `your-client-secret`. Replace them with your own OAuth client's ID and secret.
  - Try running manually: `npx @tianyulu/google-workspace-mcp` and check stderr for errors.
- **Authorization errors:**
  - Ensure Docs, Sheets, Slides, Drive, Gmail, and Calendar APIs are enabled in Google Cloud Console.
  - `Error 403: access_denied`, or "has not completed the Google verification process": the account logging in is not a test user of your app. Add it under [Audience](https://console.cloud.google.com/auth/audience) > "Test users".
  - `invalid_grant`: the login has ended. It does so after 7 days while the app is in testing, when the account's password changes, and after six months without use. Authorize again.
  - Confirm that all required scopes (Docs, Sheets, Drive, `gmail.modify`, `calendar.events`) are listed under [Data Access](https://console.cloud.google.com/auth/scopes).
  - Re-authorize: `npx @tianyulu/google-workspace-mcp auth`, or open the URL a tool call answers with (see [Authorizing From a Conversation](#authorizing-from-a-conversation)).
  - Delete `~/.config/google-docs-mcp/token.json` and re-authorize if upgrading — Gmail and Calendar scopes were added in later versions, so existing tokens must be refreshed.
  - Remote (Cloud Run) users must sign out and sign back in from their MCP client so Google reissues consent with the new scope list.
- **"The Google Slides API is not enabled":**
  - Open the link in the message, enable the API in the Google Cloud project of your OAuth client, and wait a few minutes. You need not authorize again.
- **Tab errors:**
  - Use `listTabs` to see available tab IDs.
  - Without a `tabId`, a tool uses the first tab only. When the document has other tabs, the answer of a tool that reads, searches, appends or replaces the content says so. `findAndReplace` covers every tab.
- **"Page not found" on claude.ai during OAuth sign-in (remote deployments):**
  - Symptom: clicking Connect on a custom MCP connector lands on the Claude "Page not found" page instead of the Google sign-in screen.
  - Cause: Cloud Run cold start. The first request to an idle service times out before the container finishes spinning up, and Claude routes the failed redirect to its 404 page.
  - Workaround: hard-refresh the page (`Cmd+Shift+R` on macOS, `Ctrl+Shift+R` on Windows/Linux). The second request hits a now-warm instance and the OAuth flow proceeds normally.
  - Permanent fix: set `--min-instances=1` on your Cloud Run service to keep one instance always warm (`gcloud run services update <service> --region <region> --min-instances=1`). Costs ~$2–3/month for the memory reservation.
- **Re-authenticated unexpectedly after a redeploy (remote deployments):**
  - Cause: `JWT_SIGNING_KEY` is auto-generated on each container start, so redeploys invalidate all previously issued sessions.
  - Fix: set a stable `JWT_SIGNING_KEY` env var on the Cloud Run service so it survives restarts: `gcloud run services update <service> --region <region> --update-env-vars JWT_SIGNING_KEY=$(openssl rand -hex 32)`. Sessions minted after this change will survive future redeploys.
- **High CPU with multiple MCP sessions:** Some clients call `tools/list` very often. The server builds the list once at startup and answers every request with it, so that costs next to nothing. If you see sustained load, capture a few seconds with `sample <pid> 1 10` (macOS) or `node --cpu-prof` and report it.

---

## Google Cloud Setup Details

<details>
<summary>Step-by-step Google Cloud Console instructions</summary>

> For **remote deployment**, create an OAuth client of type **Web application** (not Desktop app). Use Desktop app only for local stdio usage.

1. **Go to Google Cloud Console:** Open [console.cloud.google.com](https://console.cloud.google.com/)
2. **Create or Select a Project:** Click the project dropdown > "NEW PROJECT". Name it (e.g., "MCP Docs Server") and click "CREATE".
3. **Enable APIs:**
   - Navigate to "APIs & Services" > "Library"
   - Search for and enable: **Google Docs API**, **Google Sheets API**, **Google Slides API**, **Google Drive API**, **Gmail API**, **Google Calendar API**
4. **Configure the consent screen:**
   - Open [Google Auth platform > Branding](https://console.cloud.google.com/auth/branding) and click "Get Started"
   - Fill in the app name and support email, choose "External" as the audience, add a contact email, accept the policy and click "Create"
   - Under [Audience](https://console.cloud.google.com/auth/audience) > "Test users", click "Add users" and add every Google account that will log in
   - Under [Data Access](https://console.cloud.google.com/auth/scopes), click "Add or Remove Scopes", add `documents`, `spreadsheets`, `drive`, `gmail.modify` and `calendar.events`, and click "Save"
5. **Create the client:**
   - Under [Clients](https://console.cloud.google.com/auth/clients), click "Create Client"
   - Choose the application type "Desktop app", name it and click "Create"
   - Copy the **Client ID** and **Client Secret**

Google ends a login after 7 days while an External app's publishing status is "Testing". To stay logged in longer, publish the app under [Audience](https://console.cloud.google.com/auth/audience).

</details>

---

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, architecture overview, and guidelines.

## License

MIT -- see [LICENSE](LICENSE) for details.
