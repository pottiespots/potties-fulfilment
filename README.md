# Potties Order Desk

One secure web app for the whole order pipeline: **Shopify order → Potties HQ check → foundry accepts → manufacturing → packing (with proof photos and customisation check) → courier collects → tracking sent to the customer via Shopify → delivered**. It also covers LL Manufacturing purchase orders, covers & accessories stock, and every supplier invoice and proof of payment.

Built with Next.js 16, PostgreSQL (Drizzle ORM) and Supabase Storage. Runs on the free plans of **Netlify** (hosting) and **Supabase** (database and files). `vercel.json` is included in case you move to Vercel later.

## Who sees what

| | Foundry login | Potties HQ login |
|---|---|---|
| Orders | Only orders HQ has sent them | All orders |
| Accept / ask a question | ✓ | — |
| Change status (Accepted → Manufacturing → Packing → Packed) | ✓ | ✓ (correction, logged) |
| Download packing slip, waybill, artwork | ✓ | ✓ |
| Upload proof photos | ✓ | ✓ |
| Add tracking (sent to Shopify, customer emailed) | ✓ | ✓ |
| Notes | ✓ | ✓ plus **HQ-only** notes the foundry never sees |
| Own invoices: received, paid, proof of payment (**My invoices**) | ✓ | ✓ |
| Invoices, proof of payment, LL Manufacturing, stock, logins | — | ✓ |

The foundry can’t open any HQ page, and every file download checks the login. The foundry can download its **own** invoices and the proofs of payment for them, and gets an email when an invoice is recorded, paid or a POP is uploaded. LL Manufacturing's and other suppliers' invoices and POPs are never served to a foundry login.

**Compliance rules built in**

- HQ must tick “checked customisation and address” before sending to the foundry. Any change to the custom text is recorded.
- The foundry can’t mark **Packed** until it has ticked the customisation check and “packing slip is in the box”, and uploaded a photo of the packed box.
- Tracking can only be added once an order is packed. Set `REQUIRE_HQ_PROOF_APPROVAL=true` to also require HQ to approve the photos first.
- Every action is written to the order’s history with who did it and when.

## Going live (about an hour, all on free plans)

### 1. Supabase (database and file storage)
1. Create a project at [supabase.com](https://supabase.com) (region: *South Africa* or *EU West*).
2. **Storage → New bucket** named `fulfilment`. Leave it **private**.
3. Keep these three values for step 2:
   - **Project Settings → Database → Connection string → Transaction pooler**. This is `DATABASE_URL`.
   - **Project Settings → API → Project URL**. This is `SUPABASE_URL`.
   - **Project Settings → API → service_role key**. This is `SUPABASE_SERVICE_ROLE_KEY`. Keep it secret.

### 2. Netlify (hosting)
1. Sign up at [netlify.com](https://netlify.com) with GitHub. Choose **Add new site → Import an existing project → GitHub** and pick this repository.
2. The build settings come from `netlify.toml`, so leave them as they are. The build runs `npm run db:migrate && npm run build`, which applies database changes on every deploy.
3. Under **Environment variables**, add the values from `.env.example`. You need at least:
   - `DATABASE_URL`, `SESSION_SECRET` (any 32+ random characters), `APP_URL`
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET=fulfilment`
   - `CRON_SECRET` and `SETUP_CODE` (any long random text)
4. Deploy. Under **Site configuration → Change site name**, choose a name like `potties-orders`, which gives `https://potties-orders.netlify.app`. Set `APP_URL` to that address and redeploy. You can add your own domain later under **Domain management**.

The daily 07:00 job runs as a Netlify scheduled function (`netlify/functions/daily-reminders.mts`).

**Free plan limits to know about**
- **Netlify:** 300 credits a month, which is plenty for a team of a few people.
- **Supabase:**
  - 500 MB database and 1 GB file storage. Photos are shrunk to about 300 KB, so that's roughly 800 orders of photos. After that, delete old photos or upgrade.
  - Free projects pause after a week with no activity. The daily job keeps the project awake.
- **Uploads:** each file can be up to 4 MB.

### 3. First login
Open your app’s address. Because there are no logins yet, it shows **First-time setup**. Enter the `SETUP_CODE` you added in Netlify and create your Potties HQ login. The page closes for good once a login exists. Then add the foundry’s login under **Logins** and choose “Foundry” as the access.

### 4. Shopify
Since January 2026, Shopify makes new private apps in the **Dev Dashboard**. They no longer give a permanent token; the app logs in with a client ID and secret.
1. In Shopify admin, go to **Settings → Apps → Develop apps** and choose **Build apps in Dev Dashboard**. Create an app called “Potties Order Desk”.
   - Create it from **your own store’s account**. Shopify only lets an app log in like this when the app and the store belong to the same organisation.
2. In the app’s **Configuration / Versions**, set the Admin API scopes:
   - `read_orders`
   - `read_products`, `read_inventory` (so **Stock** can check counts against Shopify)
   - `read_merchant_managed_fulfillment_orders`, `write_merchant_managed_fulfillment_orders`
   - `read_fulfillments`, `write_fulfillments`
   - Optional: `read_reports`, so the dashboard can show site visits and conversion rate. Shopify also asks for access to protected customer data for this.

   Then **release** the version.
3. **Install** the app on your store (Home → Install app).
4. From **Settings / Client credentials**, copy the **Client ID** into `SHOPIFY_CLIENT_ID` and the **Client secret** into `SHOPIFY_CLIENT_SECRET`. Set `SHOPIFY_STORE_DOMAIN` to `your-store.myshopify.com`.
5. Webhooks make new orders appear instantly. Without them, orders still come in when you press **Sync Shopify** and every morning. To add them:
   - Go to Shopify admin → **Settings → Notifications → Webhooks**.
   - Add `Order creation`, `Order update`, `Order cancellation` and `Fulfillment update`, all in JSON format, each pointing to `https://<your app>/api/shopify/webhooks`.
   - Copy the signing key shown on that page into `SHOPIFY_WEBHOOK_SECRET`.
6. Redeploy on Netlify. In the app, go to **Logins → Check connections**, which should say Shopify is *Working*. Then press **Sync Shopify**.

If you still have an older custom app with a permanent `shpat_` token, put it in `SHOPIFY_ADMIN_TOKEN` instead of the client ID and secret.

**How customisation is detected:** the sync reads each order line's custom properties. Any property whose name includes *engraving, lid, cast, name, initials, monogram, personal, custom, text* or *message* is shown to the foundry as the customisation. Properties starting with `_` are ignored.

### 5. Email notifications (optional, recommended)
Create a free [Resend](https://resend.com) account and verify your domain. Then set:
- Email (see **Email** below): `SMTP_USER` + `SMTP_PASS` (Gmail), or `RESEND_API_KEY` + `EMAIL_FROM`
- `HQ_NOTIFY_EMAIL`, `FOUNDRY_NOTIFY_EMAIL`
- `LL_ORDER_EMAIL` (purchase orders are emailed to LL)

Emails sent:
- **To the foundry:** each new order, HQ replies, requests for new photos, reminders, and a 07:00 summary of deadlines (Mon–Sat).
- **To HQ:** foundry questions, problems flagged by the foundry, failed tracking pushes, and a daily summary.

Without email set up, the app still works. Reminders are recorded in the order history only.

### 6. Your real products
Under **Stock** (or straight from the “In Shopify, not on this list” box there), add your products. Use **the same SKUs as Shopify**: stock reserved for open orders is matched by SKU.

## COGS sheet, Google Drive and Gmail sync

A Google Apps Script (`docs/google-apps-script/PottiesSync.gs`) runs **every hour inside your Google account**. It keeps the dashboard and the **Potties_COGS_Streamlined** sheet in step. It runs on Google's servers, so it works with your computer off and isn't affected by Claude's network rules.

Each system is in charge of different things:
- **The COGS sheet is in charge of money**: supplier invoices, amounts and payments (tab 8. Invoices).
- **The dashboard is in charge of fulfilment**: stages, deadlines, tracking, proof photos and packing slips.

Every hour the script:
1. Sends every invoice row in **8. Invoices** to the dashboard (`POST /api/integration/invoices`). Quotes and superseded rows are skipped. For each invoice it sends the next instalment due date, whether it's paid, and the PDF link it finds in Drive › Invoices or Purchase Orders.
2. Writes a **15. Fulfilment** tab into the sheet, with each order's stage, ship-by date, courier and tracking number.
3. Saves each order's Shopify packing slip as **Packing slip #order.pdf** into **Drive › Potties › Fulfilment › #order**, along with proof photos and proofs of payment. The PDF is also attached to the order on the dashboard (**Download PDF**).
4. Saves Gmail attachments that mention an order number (waybills, artwork) into that folder and links them to the order.
5. Removes any dashboard invoice that is no longer a valid row on **8. Invoices**, meaning its row was deleted or its Type starts with REMOVE, SUPERSEDED, VOID or QUOTE. The sheet is the single source of truth. To remove a duplicate, delete its row or type REMOVE in its Type cell. Invoices with a proof of payment attached are not removed automatically; the sync log lists them, and you can use **Remove** on the Invoices page. Note: an invoice attached by hand in the Order Desk is also removed at the next sync unless it's on the sheet.
6. Logs the run (`POST /api/integration/report`). The result shows on the **Dashboard**, **Invoices** and **Logins → Check connections**.

**Setup (once):**
1. Go to script.google.com and click **New project**. Sign in with the Google account that owns the COGS sheet.
2. Paste in the file, set `TOKEN` to your `INTEGRATION_TOKEN`, then save.
3. Choose the **setup** function and click **Run**. Allow the access Google asks for (Sheets, Drive, Gmail and external requests).

The Netlify site must be **public**, because the app's own login protects the pages.

## WhatsApp inbox

**WhatsApp** in the HQ menu is a shared inbox for your business WhatsApp number. Customer messages, photos and voice notes appear live, and you can reply from the dashboard instead of a separate phone.
- **Linked orders:** each chat is matched to its order by phone number, so the order, stage and tracking show above the chat.
- **Quick replies:** ready-made replies such as order status, ship date and tracking fill the box for you to check before sending.
- **Ticks:** sent, delivered and read (blue).
- **Alerts:** the menu shows the unread count. The Dashboard lists customers waiting for a reply, and turns red when the 24-hour reply window is nearly closed.

It uses Meta's official **WhatsApp Business Cloud API**.

**WhatsApp's rules to know**
- **24-hour window:** you can reply freely for 24 hours after the customer's last message. After that, or to message someone first, WhatsApp only allows an **approved template**; the inbox shows the template form automatically.
- **Cost:** replies inside the 24-hour window are free. Templates are charged per message by Meta, and utility templates sent inside the window are free.
- **Your number:**
  - A number connected to the Cloud API normally can't stay in the WhatsApp or WhatsApp Business app on a phone.
  - You can use a **new number** (any SIM or landline that can receive an SMS or call once). Or you can **move your current number**: delete it from the WhatsApp Business app first. Chat history stays on the phone and does not move to the inbox.
  - **Coexistence** keeps the number in the phone app *and* on the API, with replies typed on the phone showing in the inbox. It is only offered through a Meta partner's sign-up, not the self-serve developer setup.

**Setup (about 30–45 minutes)**
1. **Meta business portfolio:** at business.facebook.com, make sure Potties has a business portfolio. Fill in the business details; Meta may ask for business verification later.
2. **Create the app:**
   - At developers.facebook.com → **My Apps → Create app**, choose the use case **Connect with customers through WhatsApp** and select the Potties business portfolio.
   - Under **WhatsApp → API Setup** you get a free test number. Use it to try things first: add your own phone as a test recipient.
3. **Add your real number:** in **WhatsApp → API Setup → Add phone number**, enter the display name (Potties) and verify the number by SMS or call. Note the **Phone number ID** and the **WhatsApp Business Account ID** shown there.
4. **Permanent access token** (the token on the API Setup page expires after 24 hours):
   1. In business.facebook.com → **Settings → Users → System users**, add a system user with the Admin role.
   2. Click **Assign assets** and give it the app and the WhatsApp account (full control).
   3. Click **Generate token**, choose the app, and tick `whatsapp_business_messaging` and `whatsapp_business_management`.
   4. Copy the token; Meta shows it only once.
5. **App secret:** in the app → **App settings → Basic → App secret → Show**, copy it.
6. **Netlify:** under **Site configuration → Environment variables**, add:
   - `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`
   - `WHATSAPP_VERIFY_TOKEN`: any long random text you make up

   Then **Deploys → Trigger deploy**.
7. **Webhook:**
   1. In the app → **WhatsApp → Configuration → Webhook → Edit**, set the Callback URL to `https://potties-orders.netlify.app/api/whatsapp/webhook` and the Verify token to the same text as `WHATSAPP_VERIFY_TOKEN`. Click **Verify and save**.
   2. Under **Webhook fields**, subscribe to **messages**. Subscribe to **smb_message_echoes** too if you use coexistence.
8. **Go live:** in the app's **App settings → Basic**, add a Privacy Policy URL (your Shopify privacy policy page), then switch the app from **Development** to **Live**. Real customer messages only arrive once it is live.
9. **Payment method:** add one in WhatsApp Manager (needed for templates beyond the free allowance).
10. **Template:** in WhatsApp Manager → **Message templates**, create at least one utility template, for example `order_update`: "Hi {{1}}, an update on your Potties order {{2}}. Reply here if you have any questions." Once approved it appears in the inbox.
11. **Check:** open **Logins → Check connections**. WhatsApp should show *Connected to +27 …* with the number of approved templates. Send a WhatsApp to your business number from another phone; it should appear in the inbox within a few seconds.

Customer photos and voice notes are copied into the app's own storage the first time they are opened, because Meta deletes media after 30 days.

## Email

The dashboard emails the foundry (new orders, chase reminders, invoices), HQ, LL Manufacturing and, from **Customers**, your customers. Pick one way to send:

**Gmail (simplest, no DNS changes)**
1. Sign in to the Gmail account the emails should come from. Turn on 2-Step Verification if it is off (myaccount.google.com → Security).
2. Open https://myaccount.google.com/apppasswords, make an app password called `Order Desk`, and copy the 16 letters.
3. In Netlify add `SMTP_USER` (the Gmail address) and `SMTP_PASS` (the 16 letters, tick "Contains secret values"). Optional: `EMAIL_FROM=Potties <that Gmail address>` to set the name people see.
Gmail allows about 500 emails a day.

**Resend (emails from @pottiespots.co.za)**: add the domain at resend.com, put its DNS records where the domain is managed, then set `RESEND_API_KEY` and `EMAIL_FROM=Potties <orders@pottiespots.co.za>`.

Who gets what: `FOUNDRY_NOTIFY_EMAIL`, `HQ_NOTIFY_EMAIL`, `LL_ORDER_EMAIL` (several addresses: separate with commas). Optional `EMAIL_REPLY_TO`. Redeploy after changing settings; **Logins → Check connections → Email** then says whether the login works.

**Foundry emails are off until you switch them on** (Logins → Check connections → Email). While off, nothing is emailed to the foundry; the order history still records everything. The same box has **Send a test email to HQ**, which only goes to `HQ_NOTIFY_EMAIL`.

## Customers (CRM)

**Customers** lists everyone who ordered on Shopify or wrote on WhatsApp, one record per person (matched by phone number, then email). Each customer page shows their orders, the WhatsApp conversation with a reply box, an email form with ready-made texts filled in from their order, every email sent, and a private HQ note. Filters: waiting for reply, open orders, on WhatsApp, no order yet, repeat customers.

## Stock

**Pots are made to order**: an order is cast, not taken from stock, so pots keep no stock count and are not compared with Shopify; the page shows how many are “to cast” for open orders. Only physical stock is counted: bags, covers, and pots you really hold (e.g. the duplicate Prosport set, marked “not for sale”). Kept stock comes off on-hand automatically when an order ships (logged as “Shipped #PT…”). Change a product’s **Stock type** under Edit details.

**Stock** lists every product in one place, grouped as pots, covers & bags, accessories and other. Each row shows on hand, coming (pots being cast, or LL orders), reserved for open orders, available, and Shopify’s own count.
- **Shopify check (kept stock only):** ✓ when available matches what Shopify can still sell; red “Shopify N (±diff)” when they differ, with a **Use Shopify count** button for when Shopify is right. It needs the `read_products` and `read_inventory` scopes. Products in Shopify that are missing here show in their own box with an **Add** button.
- **Not for sale:** set “Sold on Shopify? → No, held stock only” for stock you hold but don’t sell (e.g. the duplicate Prosport set). It is counted in stock but not compared with Shopify.
- **Every change is logged:** pick a reason (stock take, received, sold outside Shopify, damaged, correction) when you save; receiving a PO logs itself. See **Recent stock changes**.

## Claude access (read-only key)

To let Claude help run Potties without your password: **Logins → Check connections → Claude access → Make a new key**. Copy the key (shown once) and give it to Claude through the secure credential form (never paste it in a chat). Claude can then read `/api/claude/overview`, `/orders`, `/customers`, `/whatsapp`, `/invoices` and `/stock`. It cannot change, send or delete anything. The page shows when each key was last used; **Revoke** stops it immediately.

## Packing slips

Shopify doesn't let other apps download its packing slip PDF. So the dashboard builds the slip from **your store's own packing slip template**, filled in with the order from Shopify. The result is the same layout you get from Shopify admin → Print packing slip: ship to, bill to, items with images, SKU, quantities and notes.

- The template is Shopify's standard one by default.
- If you've changed yours, copy it from Shopify admin → **Settings → Shipping and delivery → Packing slips → Edit**. Paste it under **Logins → Check connections → Packing slip template**.

## Day to day

- **Potties HQ** starts on the **Dashboard**. Its top row shows the money picture for the last 30 days, all compared with the 30 days before:
  - Shopify sales and cash received
  - what was paid to suppliers, and the net cash flow
  - what customers still owe (EFT and pending payments) and what is still owed to suppliers

  The **Sales & cash** tab adds sales per day, cash in by payment method, sales channels, best sellers and site visits. You can switch between 7 days, 30 days and this month, and the **Shopify ↗** buttons open the matching page in Shopify admin. Sales figures come from Shopify orders and refresh every 15 minutes. **All time** shows total cash flow since the first sale. It lists each month's Shopify money in, refunds and supplier payments out, with a running total. It also shows what's still to collect and to pay, and the position once everything is settled. The Order Desk keeps its own copy of every Shopify payment (`cash_ledger`), so history isn't lost after Shopify's 60-day limit. Shopify only shares the last 60 days of orders with apps.
- Below that, the Dashboard lists everything that needs you, each with a button to act. Use the tabs to see only **Orders** (new orders to send, foundry questions, late orders, proof to approve), only **Invoices** (overdue and unpaid invoices, missing proofs of payment, next payments) or only **LL & stock** (late LL deliveries, low stock).
- **The foundry** starts on **My orders**, sorted by ship-by date. They tap an order to accept it, change its status, upload photos, download the packing slip and add tracking. The **Deadlines** tab shows a two-week timeline. Tap a number at the top (New, Late, Ship in 3 days, Waiting for tracking) to see only those orders. Each order has a **To do** list on the right showing what's done and what's next. HQ sees the same list on its order page, with HQ and Foundry steps marked, through to delivery. Once the courier collects and tracking is added, the order is complete for the foundry. A wrong or blurry photo can be taken off with **Remove** under it, until the order has shipped. Removals are recorded in the history, and HQ must approve the proof again if it was already approved.
- **Changing a shipping address**: on the order, open **Change shipping address**, fix it and save. The packing slip shows the new address straight away, and the Drive copy is remade on the next hourly sync. If the order is already with the foundry, they get an email and a warning on the order to use the new slip. Shopify syncs then leave your address alone; **Use Shopify address again** undoes it. This changes the Order Desk only, not the address in Shopify.
- **Invoices**: attach the foundry’s Xero invoice on the order screen and LL’s invoice on its purchase order. Then mark it paid and upload the proof of payment. The **Invoices** tab shows what’s still owed to each supplier.

## Not built yet (next steps)

- **Automatic import of Xero invoices from Gmail.** For now, invoices are attached by hand: upload the PDF on the order or purchase order. Automatic import needs a Google Cloud app with Gmail access.
- Users can’t reset their own password yet. HQ sets new passwords on the **Logins** page.
- Deliveries are marked delivered automatically when Shopify receives courier tracking updates. Not every South African courier reports deliveries to Shopify, so HQ can also press **Mark delivered**.

## Updating the live app (saving Netlify credits)

Every push to `main` is a Netlify production deploy, and the free plan allows about 20 a month. Work happens on the **`dev`** branch, which Netlify doesn't build. When a batch of changes is ready and tested, `dev` is merged into `main` once and that single push goes live. See `CLAUDE.md`.

## Which version is live?

Every page shows **Version abc1234 · updated …** at the bottom, and so does `/api/health`. The number matches the latest commit on GitHub. If it doesn't, the newest update hasn't been deployed: check **Netlify → Deploys**.

## Local development

Needs Node 20+ and PostgreSQL.
```bash
cp .env.example .env.local        # set DATABASE_URL and SESSION_SECRET
npm install
npm run db:migrate
npm run db:seed                    # example data; only runs on an empty database
npm run dev                        # http://localhost:3000
```
Example logins after seeding: `hq@example.com` / `foundry@example.com`, password `potties-demo-2026`.
Without Supabase keys, uploaded files are stored in `.data/uploads`.

Checks: `npm test` (business rules, attention list, webhook signature) and `npm run lint` (TypeScript).

After changing `src/lib/db/schema.ts`, run `npm run db:generate` and commit the new file in `drizzle/`.
