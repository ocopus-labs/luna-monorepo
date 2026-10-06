# Cross-Cutting UX Patterns

Patterns that apply across all roles and screens.

---

## 1. Responsive Breakpoints

| Screen | Desktop (>1024px) | Tablet (768-1024px) | Phone (<768px) |
|--------|---------|--------|-------|
| POS Home | 3-col (sidebar + tables + info) | 2-col (sidebar + tables) | List view with status pills |
| Order Taking | 3-col (categories + items + cart) | 2-col (items + bottom cart) | Full-screen items, bottom sheet cart |
| KDS | 4-column grid | 2-column grid | 1-column scrollable |
| Dashboard | Grid cards (2x2, 3x2) | Stacked cards (2 per row) | Single column |
| Tables | Visual floor plan | Visual floor plan | List view with status |
| Settings | Sidebar + content | Full-width tabbed | Accordion sections |
| Data tables | Full table | Horizontal scroll | Card-based list |

---

## 2. Keyboard Shortcuts (POS)

Speed matters. Staff should be able to take an order without touching the screen.

| Key | Action |
|-----|--------|
| `F1` | New dine-in order |
| `F2` | New takeaway order |
| `F3` | Focus search / search menu items |
| `F5` | Send KOT to kitchen |
| `F8` | Open payment / settle bill |
| `F10` | Print bill / receipt |
| `Esc` | Back / close dialog / cancel |
| `Up/Down` | Navigate menu items |
| `Enter` | Add selected item to cart |
| `+` / `-` | Adjust quantity of selected cart item |
| `Ctrl+P` | Print current view |
| `Ctrl+F` | Global search |

Shortcuts are shown as tooltips on buttons and in a help overlay (`?` key).

---

## 3. Notification System

### Notification Channels

| Event | Who | Sound | Banner | Email | Badge |
|-------|-----|-------|--------|-------|-------|
| New QR self-order | Staff + Manager | Yes | Yes | No | Yes |
| KOT pending > 15min | Manager | Yes | Yes | No | Yes |
| KOT ready (food at pass) | Captain who placed order | Yes | Yes | No | No |
| Inventory low | Manager + Owner | No | Yes | Yes | Yes |
| Inventory out of stock | Manager + Owner | Yes | Yes | Yes | Yes |
| Payment failed | Manager | Yes | Yes | No | Yes |
| Staff invitation accepted | Owner | No | Yes | No | Yes |
| Subscription expiring (7d) | Owner | No | No | Yes | Yes |
| Subscription expired | Owner | No | Yes | Yes | Yes |
| Daily report ready | Owner + Manager | No | No | Yes | No |
| Business suspended (admin) | Owner | No | Yes | Yes | Yes |
| Discount approval needed | Manager | Yes | Yes | No | Yes |
| New announcement | All | No | Yes | No | Yes |

### Banner Behavior

- Banners slide in from top-right
- Auto-dismiss after 5 seconds (except errors which stay until dismissed)
- Click banner to navigate to the relevant screen
- Stack up to 3 banners, older ones queue

### Sound Settings

Each user can configure:
- Master sound on/off
- Individual event sounds on/off
- Volume level
- Custom alert sounds (future)

---

## 4. Date & Time Handling

| Context | Format | Example |
|---------|--------|---------|
| Dashboard cards | Relative | "2h ago", "Yesterday" |
| Order timestamps | Time only (today) / Date+Time (older) | "2:30 PM" / "28 Mar, 2:30 PM" |
| Reports | Full date | "28 March 2026" |
| CSV exports | ISO 8601 | "2026-03-28T14:30:00" |
| Period selectors | Date picker | Calendar widget |
| KDS elapsed time | Minutes only | "14m" |

All dates stored in UTC. Displayed in business's configured timezone.

---

## 5. Currency & Number Formatting

| Context | Format | Example |
|---------|--------|---------|
| Prices (menu, cart, bill) | Currency symbol + amount | $350, $1,200 |
| Large numbers (dashboards) | Abbreviated | $4.2L, $18.6L |
| Percentages | 1 decimal | 12.5%, 4.2% |
| Quantities | Integer | 42 orders |
| Weights | 1 decimal + unit | 2.5 kg, 500 ml |

Currency is configurable per business (INR, USD, EUR, etc.). The `L` abbreviation is INR-specific (Lakh = 100,000). Other currencies use K (thousand) and M (million).

---

## 6. Loading States

| Screen | Loading Pattern |
|--------|----------------|
| Dashboard | Skeleton cards (grey pulsing rectangles matching card layout) |
| Data tables | Skeleton rows (5 rows of grey bars) |
| KDS | "Connecting to kitchen..." spinner |
| Charts | Skeleton chart area |
| Forms | Disabled inputs with spinner on submit button |
| POS menu items | Skeleton grid of item cards |

Never show a blank page. Always show either content or a loading skeleton that matches the content shape.

---

## 7. Error States

| Error Type | Display |
|------------|---------|
| Network error | Toast: "Connection lost. Retrying..." with retry button |
| 401 Unauthorized | Redirect to login with return URL |
| 403 Forbidden | Toast: "You don't have permission for this action" |
| 404 Not found | Full-page "Not found" with back button |
| 500 Server error | Toast: "Something went wrong. Please try again." |
| Validation error | Inline field errors below the input |
| Empty state | Illustration + message + primary action button |

### Empty States (per section)

| Section | Message | Action |
|---------|---------|--------|
| No orders yet | "No orders yet. Start by creating your first order!" | [Open POS] |
| No menu items | "Your menu is empty. Add your first dish!" | [Add Item] |
| No team members | "You're flying solo! Invite your team." | [Invite Member] |
| No customers | "No customers yet. They'll appear after first orders." | None |
| No inventory | "Track your stock by adding inventory items." | [Add Item] |

---

## 8. Search Behavior

### Global Search (`Ctrl+F` or search icon)

Available on every page. Searches across:
- Menu items (name, category)
- Orders (order number, customer name)
- Customers (name, phone, email)
- Staff (name, email)
- Tables (table number)

Results grouped by category with top 5 per category. Click result to navigate.

### In-Page Search

Data tables have inline search that filters the current view:
- Debounced (300ms delay after typing stops)
- Highlights matching text in results
- Shows result count
- Clear button (X) to reset

---

## 9. Print Support

| What | When | Format |
|------|------|--------|
| KOT | Staff sends order to kitchen | Thermal printer (80mm width) |
| Bill / Receipt | Staff settles payment | Thermal printer or A4 PDF |
| Daily Report | Manager end-of-day | A4 PDF |
| Invoice | Payment completed (if tax enabled) | A4 PDF with GST details |
| Order Summary | Customer requests | Thermal or A4 PDF |
| CSV Export | Any data table | Downloaded CSV file |

### Thermal Printer Format (KOT)

```
================================
        RESTAURANT NAME
================================
KOT #47          Table: 7
Captain: Amit
Time: 2:30 PM    30 Mar 2026
--------------------------------
2x Biryani (Chicken)
   - Extra spicy
1x Dal Fry
1x Raita
--------------------------------
Special: Birthday cake at 8:30pm
================================
```

### Thermal Printer Format (Receipt)

```
================================
        RESTAURANT NAME
       123 MG Road, Bangalore
       Ph: +91 80 12345678
       GSTIN: 29ABCDE1234F1Z5
================================
Bill #: INV-2026-1247
Table: 2    Date: 30 Mar 2026
Captain: Rahul   Guests: 2
--------------------------------
1x Paneer Tikka         280.00
1x Butter Chicken       370.00
   +Spicy
2x Naan                  60.00
--------------------------------
Subtotal                710.00
CGST (2.5%)              17.75
SGST (2.5%)              17.75
--------------------------------
TOTAL                   745.50
Paid: Cash              800.00
Change                   54.50
--------------------------------
Thank you! Visit again.
================================
```

---

## 10. Accessibility

| Feature | Implementation |
|---------|---------------|
| Skip navigation | "Skip to main content" link at top |
| Keyboard navigation | All interactive elements focusable with Tab |
| Screen reader | ARIA labels on icons, buttons, and status indicators |
| Color contrast | WCAG AA minimum (4.5:1 text, 3:1 large text) |
| Focus indicators | Visible focus ring on all interactive elements |
| Dialog focus trap | Focus stays within open dialogs |
| Status announcements | Screen reader announces toast notifications |
| Reduced motion | Respects `prefers-reduced-motion` media query |

---

## 11. Dark Mode

- Toggle via theme switcher in sidebar footer
- Persisted in localStorage
- FOUC prevention via inline script in `app.html`
- All colors use CSS variables (no hardcoded colors)
- Charts and data visualizations adapt to dark mode
- KDS defaults to dark mode (kitchen environment, less eye strain)

---

## 12. Offline Capabilities (Future)

| Feature | Offline Behavior |
|---------|-----------------|
| POS order taking | Works offline, queue syncs when back online |
| KDS | Caches current orders, no new orders until reconnected |
| Payment processing | Requires connectivity, shows clear error |
| Dashboard | Shows last cached data with "Last updated X min ago" |
| Menu browsing | Cached menu works offline |
| Settings changes | Requires connectivity |

Offline indicator: amber bar at top "You are offline. Orders will sync when connected."
