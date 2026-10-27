# Selling on account: help for owners and managers

Some customers buy now and pay later: a regular, a company, a school. Luna keeps what each of them owes, when each bill falls due and what they have paid. You find it in *Finance › Receivables*.

Owners and managers see receivables, set credit and record payments. The accountant can see receivables and statements and record payments (into cash in hand, not the till's drawer), but can't change credit or void a receipt. Staff never see what a customer owes; at the till they only see whether a bill fits under the customer's credit.

Nothing goes on account until a manager gives a customer a credit limit. Selling on account needs a connection: it is not available while a till is offline.

## Give a customer credit

1. Open the customer in *Customers*. Their *Account* section says "No credit set up. Give them a credit limit to sell on account."
2. Press *Open account*.
3. Under *Credit terms*, fill in:
   - *Credit limit*: the most this customer may owe at one time. Leave it empty to turn credit off.
   - *Credit days*: days after a sale that its bill falls due (0 to 365). 0 means the bill is due the same day.
4. Press *Save terms*. You'll see "Credit terms saved".

You can change the terms at any time. Lowering the limit below what they already owe doesn't cancel any bill; it only stops new bills going on account until they pay. A customer who has been erased or merged can't be given credit.

## Putting a bill on account at the till

1. Add the customer to the bill. Without one, the payment screen says "Add a customer to put the bill on their account."
2. Open the payment screen. Under the payment tiles you'll see *On account for* and the customer's name.
3. Press *Put ₹… on account*. Everything still due on the bill goes on their account, and its due date is set from their credit days.

What the person at the till sees:

| Who | What they see |
|---|---|
| Owner or manager | "Credit left: ₹…" |
| Staff | "Within this customer's credit" or "More than this customer's credit allows" |

When the bill is more than the credit left, the button stays off. If someone tries anyway (for example, two tills at once), Luna refuses with "This is more than the customer's credit left (…). Take part of it another way." for a manager, or "This is more than the customer's credit allows. Take part of it another way, or ask a manager." for staff. On a bill that is paid later, you can take a part payment first and put the rest on account.

Other messages you may see:

- "No credit set up for this customer": nobody has given them a credit limit.
- "On account needs a connection.": the till is offline. Take another payment, or wait until it is back online.

In *Finance › Payments* the payment shows as *On account*, and the summary says how much was "put on customers' accounts (not received yet)". It is not counted as money received until the customer pays.

## The receivables list

*Finance › Receivables* lists customers with an account, most overdue first. At the top:

- *Owed to you*, *Overdue*, *Credits* and *Customers*;
- what is owed by age past the due date: *Not due*, *0–30 days*, *31–60 days*, *61–90 days* and *Over 90 days*. Anything over 90 days is shown in red;
- "As of" and the date, in your business's own calendar.

Use *Search customers* to find someone, and the *Show* menu to pick *Everyone*, *Owing*, *Overdue* or *In credit*. A balance shown as "₹… in credit" means you owe the customer (an advance, or a bill returned after it was paid).

## One customer's account

Press a customer's name to open their account. It shows:

- *Balance*, *Overdue* and *Credit left*;
- *Credit terms* (owners and managers only);
- *Bills still owed*: each bill, its due date, how overdue it is, and what is still owed on it. Press a bill to open the order;
- "Paid in advance: ₹…" when they have paid more than their bills.

## Statement

The *Statement* section on the same page lists every movement on the account: *Bill on account*, *Credit note* and *Payment received*, with *Owed*, *Paid* and the running *Balance*. Pick *From* and *To* dates to choose the period; it starts with *Brought forward* and ends with *Closing balance*. When the customer has a GSTIN on their profile, it is shown at the top.

*PDF*, *Share* and *Email* above the statement give the customer a copy of the same period.

## Recording a payment from a customer

Owners, managers and the accountant can do this.

1. Open the customer's account and press *Receive payment*.
2. Enter the *Amount* and pick *How they paid*: *Cash*, *UPI*, *Card*, *Bank transfer* or *Cheque*.
3. For cash, choose where it goes under *Cash goes to*: *Cash in hand* or *The till's cash drawer*. The drawer must be open; otherwise you'll see "The cash drawer isn't open. Open it, or record this into cash in hand."
4. Add a *Reference (UTR or cheque number)*. It is required for a cheque.
5. *Received on*: leave it empty for today, or pick the day the money actually came. An earlier day works while its month is open; a day in a closed month is refused ("The books are closed through …"), and a future day is never allowed. Cash into the till's drawer is always today.
6. To keep the money as an advance instead of paying bills now, turn on *Keep as an advance*.
7. Press *Record payment*. You'll see the receipt number, for example "CR-0001 recorded".

The payment pays the oldest bills first. Anything left over (or all of it, with *Keep as an advance*) stays on the account as an advance and lowers the balance.

## Applying an advance

An advance shows as "Paid in advance" on the customer's account and is counted in their balance. Under *Advances to apply* each receipt with money left on it has *Apply to bills*: it pays the oldest bills first, and what no bill needs stays an advance. You can do the same from the receipt's own page. Owners, managers and the accountant can apply an advance.

## Receipts

*Finance › Receivables › Receipts* (the *Receipts* button at the top of *Receivables*, or on a customer's account for just their receipts) lists every payment received on account, newest first. Filter by *From* and *To* date, *How they paid* and *Status* (*Standing*, *Advance left* or *Voided*). Press a receipt number to open it: how and when it was received, what it paid, any advance left, and *PDF* to download a printable receipt (the customer's name and, if registered, GSTIN; never their phone or address).

## Voiding a receipt entered by mistake

Owners and managers can void a receipt; the accountant can't.

1. Open the receipt and press *Void receipt*.
2. Say why it is being voided (required) and press *Void receipt*.

The bills it paid are owed again, any advance left on it goes, and the books reverse it (on the first open day if its month is closed). Cash that went into the till's drawer comes back out of the same drawer session; if that session has already been closed, the receipt can't be voided ("This cash went into a drawer session that has since closed…"): record the cash going back another way. A voided receipt stays in the list, marked *Voided*, with who voided it, when and why. It can't be undone; record a new receipt if needed.
