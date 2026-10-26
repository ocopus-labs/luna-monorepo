# Stock transfers: help for owners and managers

*Inventory › Transfers* moves stock between your outlets and your warehouse. It needs the Enterprise plan, the outlets covered by your franchise plan, and *Stock transfers* turned on by an owner in *Settings › Features*. (For a retail business the *Inventory* menu is called *Stock*.)

Owners and managers create, approve, dispatch, receive and cancel transfers. The accountant can see them and print their documents. Staff can't open transfers, but they do see how much of an item the other branches hold (quantities only) under *Other branches* on the item.

## Which outlets can move stock

Transfers work between outlets of the same business: a brand's own company outlets and warehouses, or one owner's outlets. A franchisee's outlet is a separate business, so moving stock to it is a sale, and Luna says "That outlet is a separate business. Sell the stock to it on a tax invoice instead."

The paper the goods travel on depends on the GSTINs:

| The two outlets | Document | Tax |
|---|---|---|
| Same GSTIN (or neither registered) | Delivery challan | None: it is not a supply |
| Two GSTINs, same state | Tax invoice | CGST + SGST |
| Two GSTINs, different states | Tax invoice | IGST |

If only one of the two has a GSTIN, the transfer is refused: "Only one of these outlets has a GSTIN. Add the other one's GSTIN in Settings › Tax, then the transfer can go on a tax invoice."

A transfer on a tax invoice is valued at the sending outlet's weighted average cost, or at cost plus 10 %. An owner chooses which in *Settings › Inventory › Transfer invoice value*. Check the choice with your CA.

## Sending or asking for stock

1. *Inventory › Transfers*, then *New transfer*.
2. Choose *Send stock* (you send it; it is approved as you create it) or *Ask for stock* (the other outlet approves and sends it). Asking works only for catalog products, so the other outlet can find them.
3. Pick the outlet under *Send to* or *Ask from*. If it is on another GSTIN you'll see that the transfer goes on a tax invoice.
4. Scan each piece, search for products, or use *Add by size and colour* to enter a grid. A transfer has an item limit; past it Luna asks you to split it into two.
5. Add a note (van number, who carries it) and press *Create transfer* or *Send request*.

If the connection drops while saving, press *Send it again*: a transfer is never saved twice.

## The steps

A transfer moves through *Requested*, *Approved*, *In transit*, *Partly received* and *Received*. The sending outlet approves and dispatches; the receiving outlet receives.

- **Approve.** The sending outlet opens a request and presses *Approve*.
- **Dispatch.** When the goods go on the van, the sending outlet presses *Dispatch* and enters what is actually going (send less if some isn't available; 0 leaves a line off). On a tax invoice every line needs an HSN code. *Dispatch and number the challan* takes the stock out at its average cost and numbers the delivery challan or tax invoice. Print it with *Challan PDF* or *Tax invoice*.
- **Cancel.** *Cancel transfer* works only before dispatch, while nothing has moved.

## Receiving

The receiving outlet opens the transfer and works through *Receive*. Scan each piece as you unpack, or type the quantities. For each line enter *Good* and *Damaged* pieces. Damaged pieces are recorded but don't go into stock.

You can receive in more than one go: each save is a receipt, and the transfer stays *Partly received*. When nothing more is coming, tick *Nothing more is coming*: the transfer closes and whatever is still missing is recorded as short. Extra pieces are recorded as excess. The *Difference* column on the transfer shows short, excess and damaged quantities.

## What happens to stock and the books

- Dispatch takes the goods out of the sending outlet's stock at its average cost. Receiving adds the good pieces to the receiving outlet's stock at that cost.
- **On a challan**, the goods sit in *Stock in transit* in the sender's books until received. Each outlet keeps a branch account for the other, and once the transfer is closed the two cancel out. Short and damaged pieces are booked as *Stock transit loss* at the receiving outlet.
- **On a tax invoice**, the sender books a branch transfer sale with output tax; the receiver books the stock and claims the input tax once the transfer is received in full or closed. For pieces that didn't arrive, the sending outlet issues a credit note (*Issue credit note*), and the receiver's input tax is reduced by the tax on those pieces. Damaged pieces are *Stock transit loss*.

Ask your CA to check the first few transfers in *Books* before you rely on them for filing.
