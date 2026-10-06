# Order item contract (POS, online, QR): PRD input

Pinned by `apps/api/src/modules/order/order-money.spec.ts` (commit `391c1fd`). Applies to `POST /business/:businessId/orders` and `POST /business/:businessId/orders/quote`. The online and QR checkouts price through the same engine.

## Item shape

| Field | Rule |
|---|---|
| `menuItemId` | The menu item's `id`. |
| `basePrice` | The item's **current** `price`. A mismatch returns 400. |
| `modifiers.size`, `modifiers.spiceLevel` | One option object `{ id, name, price }`, copied unchanged from the menu. |
| `modifiers.addOns` | An array of option objects. |
| `modifiers.preparation`, `modifiers.removals` | `string[]`. Not priced. |
| `modifiers.specialInstructions` | `string`. Not priced. |

## Option ids

- Each `id` must be a real option id from this business's menu: from the item's own `modifiers.sizes[] / spiceLevels[] / addOns[]`, or from any `menu.modifierGroups[].options[]`.
- `price` must equal that option's current price.
- **Never send names alone or generated ids.** The old POS sent `crypto.randomUUID()`, so every order with modifiers failed.
- Unknown ids and wrong prices are rejected with a readable 400, for example `Unknown size modifier "Large" for "Burger"` or `Price mismatch for size "Large": submitted 0, actual 20`. The UI must show these messages.
- **Saved carts** (sessionStorage/localStorage/offline queue) must be re-resolved against the current menu before they're sent.

## Money

- Tax, service charge, discount amount and total come from the server. The client never computes them, and the `taxRate` / `serviceCharge` request fields are ignored.
- Show the quote's `pricing` while the cart is being edited. Quotes are throttled at 20/s and 150/10s, so debounce them.
- If a quote fails, show "total unavailable" and **block** placing the order. Never fall back to the subtotal.
- Charge the created order's `balanceDue`.

## Example

```json
{
  "orderType": "takeaway",
  "items": [
    {
      "menuItemId": "m-1",
      "name": "Burger",
      "quantity": 2,
      "basePrice": 100,
      "modifiers": {
        "size": { "id": "sz-lg", "name": "Large", "price": 20 },
        "spiceLevel": { "id": "sp-hot", "name": "Hot", "price": 5 },
        "addOns": [
          { "id": "ao-cheese", "name": "Cheese", "price": 10 },
          { "id": "grp-extra-sauce", "name": "Extra sauce", "price": 3 }
        ],
        "removals": ["Onion"],
        "specialInstructions": "Well done"
      }
    }
  ],
  "discount": { "type": "percentage", "value": 10 }
}
```
