# Books: help for owners, managers and accountants

*Finance › Books* is your double-entry accounts, kept for you from every sale, refund, expense, purchase and stock movement. You don't type journal entries: each document posts its own entry a few seconds after it is final (a sale once it is paid, an expense once it is approved). Owners, managers and the accountant can read the books. Staff never see them.

Books are on the Pro plan, for shops and warehouses (the retail business type). An owner turns them on in *Settings › Features* (the feature is called *Books*). If they are off you'll see "Books are turned off"; on a lower plan, an upgrade prompt; for other business types, "Books aren't offered for this business yet".

## The screens

*Books* has eight tabs: *Day book*, *Accounts*, *Trial balance*, *Profit and loss*, *Balance sheet*, *Opening balances*, *Close period* and *Export to Tally*. Most tabs have a period control at the top: step back and forward with the arrows, pick *This month*, *Last month*, *This financial year* or *Last financial year*, or choose your own dates (up to a year). The financial year starts in the month set for your business.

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

### Balance sheet

What the business owns and owes at the end of a day (*As of*), from the books: *Assets*, *Liabilities* and *Equity*, each grouped (cash in hand, card and UPI settlements, stock in hand, duties and taxes, branch accounts, profit brought forward and profit this financial year). The line at the top says "Assets equal liabilities and equity" with both totals. If it ever says "The balance sheet doesn't balance", contact support.

Press *Compare with a year earlier* to add a column for the same day last year.

*Checks against other screens* compares *Stock in hand* with stock on hand at average cost, *Sundry debtors* with Receivables and *Sundry creditors* with Payables; each says "Matches" or shows both figures. Receivables and Payables show today only, so those two checks appear for today.

## Opening balances

Moving from another system? *Books › Opening balances* records what the business held and owed on the day it starts on Luna, as one journal entry.

1. Pick the *Go-live date*: the first day on Luna (today or earlier).
2. Enter *Cash in hand* and the *Bank balance* (negative for an overdraft).
3. Enter the *Stock value in the old system*. It is a check only: Luna shows stock on hand at average cost on that day. If they differ, count or adjust the stock, or tick *Post with this difference*.
4. Under *What customers owe*, press *Add a customer* for each customer with a balance. These become their opening balance on account (see [Receivables](receivables.md)) and count against their credit limit.
5. What the business owes suppliers is entered on each supplier (its opening balance) and shown here.
6. Choose where the *Balancing figure goes to*: *Retained earnings* or *Capital*.
7. Check *The opening entry*: *Debits = credits*. Press *Save draft* to keep it, then the owner presses *Post opening balances* and confirms.

Managers and the accountant can prepare the draft ("A draft: nothing is in the books until the owner posts it"); only the owner posts. After posting you can still *Post the changes* until that month is closed.

## Close period

Close a month once it is reviewed or filed, so nothing more is entered in it.

1. Open *Books › Close period* and pick the *Month* (it must have ended).
2. Work through the *Month-end checklist*:
   - *Nothing waiting to post to the books*. If documents are still waiting, try again in a minute.
   - *Books rebuilt and checked*. If it says *Fix first*, contact support before closing.
   - *GST returns generated (GSTR-1 and GSTR-3B)*. If your CA files them elsewhere, tick *The GST returns are filed elsewhere; close anyway*.
3. Press *Close* with the month's name and confirm.

Only the owner or the accountant can close a month. In a closed month, expenses, supplier payments, receipts and bills can't be added or changed ("The books are closed for that date"). Sales, payments and returns at the till are never refused: they post on the first open day.

*Closed months* lists each close with who and when. To reopen, the owner presses *Reopen* and gives a reason (at least 10 characters). This reopens that month and every later closed month, and the reason is recorded.

## Export to Tally

*Books › Export to Tally* makes a TallyPrime import file (XML) for a period: the ledgers it needs and one voucher per entry. Owners, managers and the accountant can make one.

1. Pick the period.
2. Press *Create Tally file*.
3. The file appears under *Files made*, with how many vouchers it holds. Press *Download*. Files stay here, so you can download one again later.

To import it, your accountant opens the company in TallyPrime, then *Import › Transactions*, and chooses the file. Ledgers the company doesn't have yet are created. Importing the same period again updates the vouchers already in Tally instead of adding copies; a document corrected in Luna shows in Tally as a cancelled voucher. Business customers and suppliers appear with their name, GSTIN and state only; other sales go to one Walk-in customers ledger.

Tally files are in rupees only. If your books are kept in another currency you'll see "Tally files are in rupees only".

Ask your CA to check the first import carefully (ledger groups, opening balances, a few vouchers against the day book) before you rely on it for statutory books.
