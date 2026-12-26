# Set up automatic purchases on iPhone

This sends Apple Pay purchases made by tapping the iPhone to PocketPal. The Shortcut sends the purchase in the background without opening a browser. PocketPal collects it the next time the Home Screen app is opened or brought back to the screen.

The relay must be deployed first. See [relay/README.md](../relay/README.md). Menu names can differ slightly between iOS versions.

## 1. Connect PocketPal

1. Open **PocketPal from its Home Screen icon**. Safari and the Home Screen app have separate data, so pair the one the child actually uses.
2. Switch to the child whose purchases this iPhone will record.
3. Open **Settings → Automatic purchases → Connect iPhone**. Enter the parent PIN if asked.
4. Enter the relay address if it isn't already filled in. If the relay has a setup password, enter that too.
5. Tap **Connect**.
6. PocketPal shows a **Shortcut URL** and a **pairing code**. Keep this screen available. You can return to **Settings → Automatic purchases → Show pairing code**.
7. Copy each value into the Shortcut as described below. Keep the pairing code private: anyone who has it can send purchases to this child's PocketPal. It cannot read the purchases.

Each connection belongs to one child. If two children share an iPhone, create a separate connection for each child and use different Wallet cards, or create separate automations.

## 2. Create the automation

1. On the iPhone, open the **Shortcuts** app.
2. Tap **Automation** at the bottom, then **+** or **New Automation**.
3. Choose **Transaction** (called **Wallet** on some iOS versions).
4. Select every Wallet card the child uses. If there is a category choice, select all categories.
5. Choose **Run Immediately**, then tap **Next**.
6. Choose **New Blank Automation** or **Create New Shortcut**.

## 3. Prepare the date

Adding the date keeps the purchase on the day it happened, even if PocketPal is opened later.

1. Tap **Add Action**, search for **Format Date**, and add it.
2. Set the date to **Current Date**.
3. Tap the date format and choose **ISO 8601**. Turn on **Include Time** if that option is shown.

## 4. Send the purchase to PocketPal

1. Add another action named **Get Contents of URL**. Do **not** use **Open URLs**.
2. In its URL field, paste the **Shortcut URL** from PocketPal. It ends in `/v1/purchases`.
3. Tap the arrow or **Show More** to expand the action.
4. Set **Method** to **POST**.
5. Set **Request Body** to **JSON**.
6. Add these fields. Add all four as **Text** fields:

| Key | Value |
|---|---|
| `code` | Paste the pairing code from PocketPal. |
| `amount` | Tap the value, choose **Select Variable → Shortcut Input**, then tap the **Shortcut Input** variable and change it to **Amount**. |
| `merchant` | Insert **Shortcut Input** again and change this one to **Merchant**. |
| `date` | Insert the **Formatted Date** from the previous action. |

7. Tap **Done**.

PocketPal records US dollars. The relay accepts amounts such as `5.50`, `$5.50`, and `USD 5.50`. If your iPhone formats currency differently, add a **Format Number** action for the Amount and send the formatted number instead.

Optional text fields are `category` (Games, Toys, Food, Clothes, Sports, Books, School, or Other) and `want` (`0` for a need). Without them, purchases are saved as wants in Other.

## 5. Test it

1. Make a small Apple Pay purchase by tapping the iPhone with one of the selected cards.
2. Open PocketPal from the Home Screen.
3. Check **Purchases**. The purchase should appear for the connected child.
4. If the purchase is at or above the parent approval amount, it waits in the parent dashboard. The payment has already happened, so approval here only controls when PocketPal records it.
5. If PocketPal doesn't have enough money recorded, the purchase appears under **Purchases waiting to be saved**. Add money and tap **Try again**.

Running the automation manually from the Shortcuts editor may not provide a Wallet transaction. A real tap is the best test.

## If a purchase is missing

- Check that the automation is enabled and set to **Run Immediately**, and that the card used is selected.
- Check the Shortcut URL and pairing code. If you disconnected and connected again, update the Shortcut with the new code.
- Make sure the iPhone had an internet connection when paying. Shortcuts does not provide PocketPal with a guaranteed retry if the phone is offline. Add any missing purchase with **Purchases → Quick add**.
- In PocketPal, open **Settings → Automatic purchases → Check for purchases**.
- If iPhone asks for permission to connect to the relay, allow it.
- Cash, physical cards, and payments made with another device such as Apple Watch are not captured by this iPhone automation. Online Apple Pay payments may also not trigger it. Test the payment types your family uses.

Don't use both this automation and the older **Open URLs** automation for the same card, or the same purchase may be recorded twice.

## Privacy and disconnecting

The relay stores only the merchant, amount, date, category, and whether it was a want or need. It doesn't store the child's nickname or card details. A purchase is deleted from the relay after PocketPal confirms it saved it. The relay can read the purchase details while holding them; they are protected by HTTPS in transit but are not end-to-end encrypted.

To disconnect, open **Settings → Automatic purchases → Disconnect**, then delete or disable the automation in Shortcuts. Disconnecting deletes purchases still waiting on the relay. **Erase all data** also disconnects every connection.

## Reminders for purchases the automation misses

In **Settings → Purchase reminders**, turn on a reminder for each child. PocketPal will ask about missing purchases when the app is opened after the chosen number of days.

For a daily reminder on the Lock Screen, create another automation in Shortcuts with **Time of Day**, choose **Daily** and **Run Immediately**, and add a **Show Notification** action saying "Did you buy anything today?". This separate automation is optional.

## Older fallback

The existing PocketPal links with `?pay=5.00&name=Ice%20cream` still work. They record the purchase in whichever browser or app opens the link, which on iPhone is usually Safari rather than the Home Screen app.
