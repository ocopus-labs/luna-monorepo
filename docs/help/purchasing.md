# Purchasing: help for owners and managers

Buying from suppliers lives under *Inventory* (called *Stock* in the sidebar for a retail business). The tabs run in the order the paperwork does: *Suppliers*, *Purchase orders*, *Goods received*, *Bills*, *Returns* and *Payables*. Inventory needs the Growth plan or above.

## Who can do what

| Task | Who |
|---|---|
| See suppliers, purchase orders and goods received | Everyone on the team (prices only for owners, managers and accountants) |
| Add or edit suppliers, raise and send purchase orders | Owners and managers |
| Approve a purchase order above the approval amount | Owners |
| Receive a delivery against a purchase order | Owners, managers and staff |
| Receive goods without a purchase order | Owners and managers |
| See bills, returns and payables | Owners, managers and accountants |
| Enter bills, issue debit notes, record or void payments | Owners and managers |
| Accept a bill that doesn't match | Owners |

## Suppliers

*Inventory › Suppliers*, then *Add supplier*. Only the name is required. Fill in the GSTIN if the supplier has one: the state is taken from it, and the state decides whether purchases carry IGST (another state) or CGST + SGST (same state). Set *Credit days* so bills fall due on the right date.

*Opening balance* is what you owed the supplier when you started on Luna, as of a date. Enter a negative amount if you had paid an advance.

Bank details are stored encrypted. Only managers and accountants can open them (*Show bank details*), and each time it is logged.

A supplier with no purchase orders can be deleted. One that has purchase orders can only be archived; *Restore* brings it back. *Export* downloads the supplier list as a CSV.

## Purchase orders

1. *Inventory › Purchase orders*, then *New PO*.
2. Pick the supplier and the order date. A draft can wait for a supplier; sending can't.
3. Add items in the unit you buy them in (bags, cases, kg). A blank price uses the item's average cost. *Add HSN / GST* sets the tax on a line. For clothing and other products with sizes, *Add by size and colour* lets you enter a whole grid at once.
4. *Save as draft*, or *Save & send*. Sending can't be undone: after that you can only receive or cancel the order.

On a sent order you can *Download PDF*, *Share on WhatsApp* or *Email supplier*.

### Owner approval

An owner can set *Settings › Inventory › Receiving and prep › Owner approval above*. A purchase order above that total (with GST), sent by a manager, shows *Waiting for approval* and doesn't go to the supplier yet. The owner opens it and chooses *Approve and send*, or *Send back* with a note saying what to change; it then returns to draft. An owner's own order goes straight out. 0 turns approval off.

## Receiving a delivery

Open the purchase order and press *Receive delivery*. For each line, enter what the scale or the count says.

- A line within the receiving tolerance (±2 % unless you changed it in *Settings › Inventory*) closes itself.
- If less arrived, choose *Keep open for the rest* or *Close short* with a reason. Staff can keep a line open; a manager closes it short.
- If more arrived, accept it with a reason. More than the limit is refused with "More than the {pct} % allowed. Raise the PO quantity first."
- *Damaged* pieces are recorded but not added to stock.
- On an order an owner approved, a price above the approved one by more than the *Receipt price tolerance* needs an owner: staff and managers see "Above the approved price. Only an owner can accept it."

Add the supplier invoice number and date, and any *Freight* and *Other charges*. *Spread charges* by value or by quantity: the charges are added to the items' cost before their average cost updates, so the stock is valued at what it really cost to land. Press *Receive*. A partial delivery leaves the order *Partly received* for the rest.

Goods that came without an order: *Inventory › Goods received › Receive without a PO*. Scan or type each item, enter the billed price, any damaged quantity and freight, then *Receive into stock*. Only owners and managers can do this, because it needs a price.

Every receipt gets a GRN number and shows in *Goods received*.

## Supplier bills

When the invoice arrives, go to *Inventory › Bills › Enter a bill* (or *Enter the supplier's bill* on the goods receipt).

1. Pick the supplier and type the invoice number and date as printed. If that number is already entered you'll see "This invoice number is already entered as {number}."
2. Tick what the invoice bills from the goods received, and type its quantities, prices and GST rates.
3. Turn off *Claim input tax* on a line whose credit is blocked (section 17(5)) and say why.
4. Add freight billed, and a round-off of up to ₹1 to match the printed total.
5. *Save bill*.

Luna checks the bill against the order and the receipt. If it matches, it is *Posted* and goes into payables and the books. If it doesn't (more than received, or a price above or below the order), it is *Held*. An owner opens it and either presses *Accept the bill* with a reason (the price difference goes to stock value for goods still on hand, the rest to purchase price variance) or a manager presses *Cancel bill*. Only a held bill can be cancelled; correct a posted one with a debit note.

*Purchase register* downloads bills by invoice date, with GST and input tax, as a CSV for your accountant (up to 400 days at a time).

## Returns and debit notes

*Inventory › Returns › Return to supplier* (or *Return goods on this bill* on a posted bill).

- *Against a posted bill*: the debit note quotes the supplier's invoice and reverses its input tax in proportion. Pieces recorded as damaged on receipt can go back too.
- *From stock, without a bill*: the goods go back at their average cost, with no GST.

Pick a reason (Damaged, Defective, Wrong item, Excess supplied, Quality, Expired or Other), then *Issue debit note*. The goods leave stock straight away and the note reduces what you owe. *Debit note PDF* on the return gives the document to send.

## Payables

*Inventory › Payables* shows what you owe each supplier, what is overdue by days past the due date, and credits in your favour. Open a supplier for the bills still owed, advances to apply, and a *Statement* for any dates (*PDF*, *Share* or *Email*; it never shows bank details).

### Paying a supplier

*Record payment*, or *Pay this bill* on a bill:

1. Enter *Amount paid* and *Paid by*: Cash, Bank transfer, UPI or Cheque. For cash, choose *Paid from*: *Cash in hand* (office cash or the safe) or *Till drawer*, which lowers what the open drawer expects at close.
2. Add the cheque number or the UTR/UPI reference, and the date (empty means today).
3. Choose what it pays: *Oldest first*, *Choose bills*, or *Advance* (apply it later with *Apply to bills* on the supplier's page). Anything left over stays as an advance.
4. *Record payment*.

### Voiding a payment entered by mistake

*Inventory › Payables › Payments*, open the payment, *Void payment*, and say why. The bills it paid are owed again, any advance left on it goes, the books reverse it, and cash from the till drawer goes back into the open drawer. This can't be undone; voided payments stay in the list under *Voided*.

## Reorder suggestions

On Pro and above, *Inventory › Reorder* suggests what to restock from each item's reorder rule. *Create drafts* turns supplier lines into draft purchase orders (and warehouse lines into transfer requests) for you to check and send.
