# Books: help for owners, managers and accountants

*Finance › Books* is your double-entry accounts, kept for you from every sale, refund, expense, purchase and stock movement. You don't type journal entries: each document posts its own entry a few seconds after it is final (a sale once it is paid, an expense once it is approved). Owners, managers and the accountant can read the books. Staff never see them.

Books are on the Pro plan, for shops and warehouses (the retail business type). An owner turns them on in *Settings › Features* (the feature is called *Books*). If they are off you'll see "Books are turned off"; on a lower plan, an upgrade prompt; for other business types, "Books aren't offered for this business yet".

## The screens

*Books* has six tabs: *Day book*, *Accounts*, *Trial balance*, *Profit and loss*, *Period lock* and *Export to Tally*. Most tabs have a period control at the top: step back and forward with the arrows, pick *This month*, *Last month*, *This financial year* or *Last financial year*, or choose your own dates (up to a year). The financial year starts in the month set for your business.

If your business has taken money in more than one currency, a *Currency* picker appears. Each currency has its own books; nothing is converted or added across currencies.

Most tabs have *Export CSV*, which downloads what is on screen for the period.

### Day book

Every entry posted in the period, in order. Each entry shows its date, the kind of document (Sales invoice, Receipt, Refund, Expense, Goods receipt, Purchase bill, Debit note, Supplier payment, Transfer challan, Transfer invoice, Stock adjustment and so on) and its debit and credit lines. Click the entry's description to open the sale, expense, bill or transfer it came from. Use the document type picker to see one kind only. The list loads 50 entries at a time; press *Show more* for the next 50.

An entry marked *Reversal* undoes an earlier one, for example when a document was corrected. If an entry was posted on a different day from its document, you'll see "document of" with the document's own date.

### Accounts (chart of accounts and ledgers)

*Accounts* is your chart of accounts with today's balance on each, grouped as Assets, Liabilities, Capital, Income and Expenses. Luna sets the chart up for you: Cash in hand, Bank account, Sundry debtors, Sundry creditors, Stock in hand, Stock in transit, a sales account per GST rate (such as "Sales @ 5%"), output and input tax per head and rate (such as "Output CGST @ 2.5%"), and one expense account per expense category. You can't add or rename accounts here; an expense account follows its category's name.

Open an account to see its ledger (*Account statement*): the opening balance, every entry with the running balance, and the closing balance for the period. On *Sundry debtors* you can filter by *Party*: *All parties*, *Walk-in*, or *One customer* (search by name or phone). A very long statement shows only its first lines; narrow the period to see the rest.

### Trial balance

Every account's balance on one day (*As of*). Debits and credits always total the same and the screen says *Balanced*. If it ever shows "Not balanced: tell support", contact support before using the figures.

### Profit and loss

Income less returns and expenses for the period, ending in *Net profit* or *Net loss*.

## Period lock

Close the books through a day once a month is reviewed or filed, so nothing more is posted on or before it.

1. Open *Books › Period lock*.
2. Under *Close the books through*, pick the day. It is usually the last day of a month and can be yesterday at the latest. Any other day is allowed, with a note that it isn't a month end.
3. Press *Close the books* and confirm.

Only the owner or the accountant can close the books; managers see the current lock and the message "The owner or the accountant closes the books."

After the lock, if an older sale or expense changes, the correction is posted on the first open day and keeps its own date. Other tabs show "The books are closed through" with the date.

You can move the lock back to reopen days. Luna asks "Reopen closed days?" first. Every change is listed under *Changes* with when, what and who.

## Export to Tally

*Books › Export to Tally* makes a TallyPrime import file (XML) for a period: the ledgers it needs and one voucher per entry. Owners, managers and the accountant can make one.

1. Pick the period.
2. Press *Create Tally file*.
3. The file appears under *Files made*, with how many vouchers it holds. Press *Download*. Files stay here, so you can download one again later.

To import it, your accountant opens the company in TallyPrime, then *Import › Transactions*, and chooses the file. Ledgers the company doesn't have yet are created. Importing the same period again updates the vouchers already in Tally instead of adding copies; a document corrected in Luna shows in Tally as a cancelled voucher. Business customers and suppliers appear with their name, GSTIN and state only; other sales go to one Walk-in customers ledger.

Tally files are in rupees only. If your books are kept in another currency you'll see "Tally files are in rupees only".

Ask your CA to check the first import carefully (ledger groups, opening balances, a few vouchers against the day book) before you rely on it for statutory books.
