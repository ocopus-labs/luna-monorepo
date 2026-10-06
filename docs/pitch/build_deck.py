#!/usr/bin/env python3
"""
RestaurantPro — pre-seed pitch deck generator.
Built on the kami parchment design system (English deck: slides-en.py).

Usage:
  pip install python-pptx
  python3 build_deck.py            -> RestaurantPro-PitchDeck.pptx

Design language: warm parchment canvas, ink-blue accent, serif-led hierarchy.
Only the CONTENT in main() should be edited for a new draft; the helpers keep
the design system consistent.
"""

from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR

# ═══════════════════════════════════════════════════════════
# Design system constants (kami parchment)
# ═══════════════════════════════════════════════════════════

PARCHMENT  = RGBColor(0xf5, 0xf4, 0xed)
IVORY      = RGBColor(0xfa, 0xf9, 0xf5)
BRAND      = RGBColor(0x1B, 0x36, 0x5D)   # ink blue
NEAR_BLACK = RGBColor(0x14, 0x14, 0x13)
DARK_WARM  = RGBColor(0x3d, 0x3d, 0x3a)
CHARCOAL   = RGBColor(0x4d, 0x4c, 0x48)
OLIVE      = RGBColor(0x5e, 0x5d, 0x59)
STONE      = RGBColor(0x87, 0x86, 0x7f)
BORDER     = RGBColor(0xe8, 0xe6, 0xdc)
WHITE      = RGBColor(0xff, 0xff, 0xff)
GOLD       = RGBColor(0x9a, 0x7b, 0x2e)   # muted accent for a single highlight

SERIF = "Newsreader"   # fallback: Charter -> Georgia
SANS  = "Inter"        # fallback: Helvetica Neue -> Arial

SLIDE_W = Inches(13.33)
SLIDE_H = Inches(7.5)


# ═══════════════════════════════════════════════════════════
# Helpers
# ═══════════════════════════════════════════════════════════

def blank_slide(prs, bg_color=PARCHMENT):
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    bg = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0,
                                prs.slide_width, prs.slide_height)
    bg.fill.solid()
    bg.fill.fore_color.rgb = bg_color
    bg.line.fill.background()
    bg.shadow.inherit = False
    return slide


def add_text(slide, text, left, top, width, height,
             font=SANS, size=18, bold=False, italic=False,
             color=NEAR_BLACK, align=PP_ALIGN.LEFT,
             vanchor=MSO_ANCHOR.TOP, spacing=None):
    tb = slide.shapes.add_textbox(left, top, width, height)
    tf = tb.text_frame
    tf.word_wrap = True
    tf.margin_left = tf.margin_right = 0
    tf.margin_top = tf.margin_bottom = 0
    tf.vertical_anchor = vanchor
    p = tf.paragraphs[0]
    p.alignment = align
    if spacing is not None:
        p.line_spacing = spacing
    run = p.add_run()
    run.text = text
    run.font.name = font
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.italic = italic
    run.font.color.rgb = color
    return tb


def add_runs(slide, runs, left, top, width, height,
             size=18, align=PP_ALIGN.LEFT, vanchor=MSO_ANCHOR.TOP,
             spacing=1.15, font=SANS):
    """runs: list of (text, color, bold)."""
    tb = slide.shapes.add_textbox(left, top, width, height)
    tf = tb.text_frame
    tf.word_wrap = True
    tf.margin_left = tf.margin_right = 0
    tf.margin_top = tf.margin_bottom = 0
    tf.vertical_anchor = vanchor
    p = tf.paragraphs[0]
    p.alignment = align
    p.line_spacing = spacing
    for text, color, bold in runs:
        r = p.add_run()
        r.text = text
        r.font.name = font
        r.font.size = Pt(size)
        r.font.color.rgb = color
        r.font.bold = bold
    return tb


def add_line(slide, left, top, width, color=BRAND, weight_pt=1.5):
    line = slide.shapes.add_connector(1, left, top, left + width, top)
    line.line.color.rgb = color
    line.line.width = Pt(weight_pt)
    return line


def add_card(slide, left, top, width, height,
             fill=IVORY, border=BORDER, border_weight=0.75):
    card = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE,
                                  left, top, width, height)
    card.adjustments[0] = 0.045
    card.fill.solid()
    card.fill.fore_color.rgb = fill
    card.line.color.rgb = border
    card.line.width = Pt(border_weight)
    card.shadow.inherit = False
    return card


def marker(slide, left, top, color=BRAND, size=Inches(0.12)):
    sq = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, left, top, size, size)
    sq.fill.solid()
    sq.fill.fore_color.rgb = color
    sq.line.fill.background()
    sq.shadow.inherit = False
    return sq


def header(slide, eyebrow, title, title_size=34, title_color=NEAR_BLACK):
    add_text(slide, eyebrow.upper(), Inches(1.0), Inches(0.62),
             Inches(11.3), Inches(0.4), font=SANS, size=11.5,
             color=STONE)
    add_text(slide, title, Inches(1.0), Inches(1.05),
             Inches(11.5), Inches(1.2), font=SERIF, size=title_size,
             color=title_color)
    add_line(slide, Inches(1.0), Inches(1.95), Inches(0.7),
             color=BRAND, weight_pt=2)


def footer(slide, page_num, tag="ocopus"):
    add_text(slide, tag, Inches(1.0), Inches(7.02), Inches(4), Inches(0.3),
             font=SANS, size=9.5, color=STONE)
    add_text(slide, f"{page_num:02d}", Inches(11.8), Inches(7.02),
             Inches(1.5), Inches(0.3), font=SANS, size=9.5,
             color=STONE, align=PP_ALIGN.RIGHT)


# ═══════════════════════════════════════════════════════════
# Slide templates
# ═══════════════════════════════════════════════════════════

def cover_slide(prs, kicker, title, subtitle, meta):
    s = blank_slide(prs)
    add_text(s, kicker.upper(), Inches(1), Inches(2.15), Inches(11.33),
             Inches(0.4), font=SANS, size=13, color=BRAND,
             align=PP_ALIGN.CENTER)
    add_text(s, title, Inches(0.8), Inches(2.65), Inches(11.73),
             Inches(1.3), font=SERIF, size=62, color=NEAR_BLACK,
             align=PP_ALIGN.CENTER)
    add_line(s, Inches(6.17), Inches(4.15), Inches(1.0), weight_pt=2)
    add_text(s, subtitle, Inches(1.5), Inches(4.45), Inches(10.33),
             Inches(0.9), font=SERIF, size=21, italic=True, color=CHARCOAL,
             align=PP_ALIGN.CENTER)
    add_text(s, meta, Inches(1), Inches(6.6), Inches(11.33), Inches(0.4),
             font=SANS, size=12.5, color=STONE, align=PP_ALIGN.CENTER)
    return s


def bullets_slide(prs, eyebrow, title, bullets, page_num, lead_note=None):
    """bullets: list of (lead, rest) — lead is brand-colored."""
    s = blank_slide(prs)
    header(s, eyebrow, title)
    y = 2.45
    if lead_note:
        add_text(s, lead_note, Inches(1.0), Inches(2.2), Inches(11.2),
                 Inches(0.6), font=SERIF, size=17, italic=True, color=OLIVE)
        y = 3.0
    row_h = (6.6 - y) / max(len(bullets), 1)
    row_h = min(row_h, 1.05)
    for i, (lead, rest) in enumerate(bullets):
        ry = Inches(y + i * row_h)
        marker(s, Inches(1.02), Inches(y + i * row_h + 0.10))
        runs = [(lead, BRAND, False)]
        if rest:
            runs.append(("  " + rest, DARK_WARM, False))
        add_runs(s, runs, Inches(1.34), ry, Inches(10.9), Inches(row_h),
                 size=16.5, spacing=1.12)
    footer(s, page_num)
    return s


def statement_slide(prs, eyebrow, big_runs, page_num, sub=None, size=32):
    """A large multi-run statement (problem / vision punch)."""
    s = blank_slide(prs)
    add_text(s, eyebrow.upper(), Inches(1.0), Inches(0.62), Inches(11.3),
             Inches(0.4), font=SANS, size=11.5, color=STONE)
    add_line(s, Inches(1.0), Inches(1.15), Inches(0.7), weight_pt=2)
    add_runs(s, big_runs, Inches(1.0), Inches(1.85), Inches(11.3),
             Inches(3.6), size=size, spacing=1.18, font=SERIF,
             vanchor=MSO_ANCHOR.TOP)
    if sub:
        add_text(s, sub, Inches(1.0), Inches(5.75), Inches(11.2), Inches(1.1),
                 font=SANS, size=15, color=OLIVE, spacing=1.22)
    footer(s, page_num)
    return s


def feature_grid_slide(prs, eyebrow, title, items, page_num, cols=3):
    """items: list of (name, desc). Laid out in a grid of cards."""
    s = blank_slide(prs)
    header(s, eyebrow, title)
    n = len(items)
    rows = (n + cols - 1) // cols
    margin_x = 1.0
    gap = 0.28
    grid_w = 13.33 - 2 * margin_x
    card_w = (grid_w - gap * (cols - 1)) / cols
    top0 = 2.35
    grid_h = 6.55 - top0
    card_h = (grid_h - gap * (rows - 1)) / rows
    for i, (name, desc) in enumerate(items):
        r, c = divmod(i, cols)
        x = Inches(margin_x + c * (card_w + gap))
        y = Inches(top0 + r * (card_h + gap))
        add_card(s, x, y, Inches(card_w), Inches(card_h))
        add_text(s, name, Inches(margin_x + c * (card_w + gap) + 0.28),
                 Inches(top0 + r * (card_h + gap) + 0.24),
                 Inches(card_w - 0.5), Inches(0.6),
                 font=SERIF, size=17.5, color=BRAND)
        add_text(s, desc, Inches(margin_x + c * (card_w + gap) + 0.28),
                 Inches(top0 + r * (card_h + gap) + 0.78),
                 Inches(card_w - 0.5), Inches(card_h - 0.9),
                 font=SANS, size=12.5, color=CHARCOAL, spacing=1.12)
    footer(s, page_num)
    return s


def metrics_slide(prs, eyebrow, title, metrics, page_num):
    """metrics: [(value, label), ...] up to 4."""
    s = blank_slide(prs)
    header(s, eyebrow, title)
    n = len(metrics)
    margin_x = 1.0
    gap = 0.3
    grid_w = 13.33 - 2 * margin_x
    card_w = (grid_w - gap * (n - 1)) / n
    top = 3.0
    card_h = 2.7
    for i, (value, label) in enumerate(metrics):
        x = Inches(margin_x + i * (card_w + gap))
        add_card(s, x, Inches(top), Inches(card_w), Inches(card_h))
        add_text(s, value, Inches(margin_x + i * (card_w + gap)),
                 Inches(top + 0.5), Inches(card_w), Inches(1.1),
                 font=SERIF, size=44, color=BRAND, align=PP_ALIGN.CENTER)
        add_text(s, label, Inches(margin_x + i * (card_w + gap) + 0.2),
                 Inches(top + 1.65), Inches(card_w - 0.4), Inches(0.9),
                 font=SANS, size=13, color=OLIVE, align=PP_ALIGN.CENTER,
                 spacing=1.1)
    footer(s, page_num)
    return s


def market_slide(prs, eyebrow, title, tiers, page_num, note=None):
    """tiers: [(label, value, desc)] TAM->SAM->SOM, widest first."""
    s = blank_slide(prs)
    header(s, eyebrow, title)
    top0 = 2.5
    row_h = 1.15
    gap = 0.22
    widths = [11.3, 8.4, 5.5]
    for i, (label, value, desc) in enumerate(tiers):
        y = Inches(top0 + i * (row_h + gap))
        w = Inches(widths[i])
        fill = [BRAND, RGBColor(0x2f, 0x4c, 0x77), RGBColor(0x52, 0x6b, 0x92)][i]
        bar = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(1.0), y,
                                 w, Inches(row_h))
        bar.adjustments[0] = 0.08
        bar.fill.solid()
        bar.fill.fore_color.rgb = fill
        bar.line.fill.background()
        bar.shadow.inherit = False
        add_text(s, label, Inches(1.28), Inches(top0 + i * (row_h + gap) + 0.18),
                 Inches(3), Inches(0.4), font=SANS, size=12, color=WHITE)
        add_text(s, value, Inches(1.28), Inches(top0 + i * (row_h + gap) + 0.5),
                 Inches(4), Inches(0.6), font=SERIF, size=26, color=WHITE)
        add_text(s, desc, Inches(1.0 + widths[i] + 0.3),
                 Inches(top0 + i * (row_h + gap) + 0.32),
                 Inches(11.3 - widths[i] - 0.3), Inches(0.7),
                 font=SANS, size=12.5, color=CHARCOAL, spacing=1.1,
                 vanchor=MSO_ANCHOR.MIDDLE)
    if note:
        add_text(s, note, Inches(1.0), Inches(6.5), Inches(11.3), Inches(0.4),
                 font=SANS, size=10.5, italic=True, color=STONE)
    footer(s, page_num)
    return s


def chapter_close(prs, message, contact):
    s = blank_slide(prs, bg_color=BRAND)
    add_text(s, message, Inches(1), Inches(2.7), Inches(11.33), Inches(1.4),
             font=SERIF, size=46, color=WHITE, align=PP_ALIGN.CENTER)
    ln = s.shapes.add_connector(1, Inches(6.17), Inches(4.35),
                                Inches(7.17), Inches(4.35))
    ln.line.color.rgb = WHITE
    ln.line.width = Pt(2)
    add_text(s, contact, Inches(1), Inches(4.7), Inches(11.33), Inches(1.2),
             font=SANS, size=15, color=RGBColor(0xd9, 0xdd, 0xe6),
             align=PP_ALIGN.CENTER, spacing=1.3)
    return s


# ═══════════════════════════════════════════════════════════
# Content
# ═══════════════════════════════════════════════════════════

def main():
    prs = Presentation()
    prs.slide_width = SLIDE_W
    prs.slide_height = SLIDE_H

    # 01 — Cover
    cover_slide(prs,
        kicker="Pre-seed · India-first, global-ready",
        title="ocopus",
        subtitle="The operating system that runs the whole restaurant — "
                 "and the salon, gym, and clinic next door — from one platform.",
        meta="Confidential  ·  Pitch deck  ·  2026.07")

    # 02 — Problem
    statement_slide(prs,
        eyebrow="The problem",
        big_runs=[
            ("A restaurant owner runs the business on ", NEAR_BLACK, False),
            ("six disconnected tools", BRAND, False),
            (" — POS, inventory, payments, delivery, loyalty, accounting — "
             "that don't talk to each other, and none of them were built "
             "for how ", NEAR_BLACK, False),
            ("India", BRAND, False),
            (" actually pays, taxes, and regulates.", NEAR_BLACK, False),
        ],
        sub="The result: manual reconciliation, revenue leaking through pricing and "
            "refund bugs, GST filed by hand, and no single view of the business. "
            "Global POS suites ignore UPI, GST/e-invoicing, and DPDPA. Local point "
            "tools solve one box each.",
        page_num=2)

    # 03 — Why now
    bullets_slide(prs,
        eyebrow="Why now",
        title="Three shifts make this the moment",
        bullets=[
            ("Digital payments went mainstream.",
             "UPI now clears billions of transactions a month; even the smallest outlet "
             "expects QR pay-at-table and online ordering as table stakes."),
            ("Compliance became mandatory, not optional.",
             "GST e-invoicing thresholds keep dropping and India's DPDPA (fines up to "
             "₹250 cr) forces real data governance — pricing legacy tools out of reach."),
            ("SMBs will pay for software that pays for itself.",
             "Post-COVID, service businesses adopt SaaS to cut labour and stop leakage. "
             "One integrated platform beats six subscriptions."),
            ("AI-native build economics.",
             "A single team can now ship what took a 20-person company five years ago — "
             "so a deep, multi-vertical platform is buildable pre-seed."),
        ],
        page_num=3)

    # 04 — Solution
    statement_slide(prs,
        eyebrow="The solution",
        big_runs=[
            ("One platform that runs operations, money, and customers", NEAR_BLACK, False),
            (" — POS, inventory, payments, delivery, loyalty, staff, tax and "
             "analytics — ", NEAR_BLACK, False),
            ("in a single multi-tenant SaaS.", BRAND, False),
        ],
        sub="Built restaurant-first, then generalized through a business-adapter layer so "
            "the same codebase runs salons, gyms, cafés and clinics — mapping "
            "“orders” to “appointments,” “menu” to "
            "“services,” “tables” to “slots.”",
        page_num=4)

    # 05 — Product (what's built)
    feature_grid_slide(prs,
        eyebrow="The product",
        title="A complete back-office, already built",
        items=[
            ("POS & Orders", "Full order lifecycle, split/merge, KOT printing, "
             "offline mode with sync, split payments, refunds."),
            ("Payments", "Per-business Stripe / Razorpay / UPI with encrypted "
             "credentials; QR pay-at-table and online checkout."),
            ("Inventory", "Stock, suppliers, purchase orders, auto-reorder, "
             "barcode scan-to-add, atomic deduction on every sale."),
            ("Customers & Loyalty", "Points, tiers, referrals, segmentation, "
             "email/SMS campaigns with funnel analytics."),
            ("Tax & Accounting", "GST / e-invoicing (IRN), multi-regime tax, "
             "exports to Tally, QuickBooks, Xero, Zoho."),
            ("Analytics", "Real-time dashboards, demand forecasting, reorder "
             "suggestions, custom report builder."),
        ],
        page_num=5)

    # 06 — The wedge / multi-vertical
    bullets_slide(prs,
        eyebrow="The wedge",
        title="One codebase, many verticals",
        lead_note="The moat isn't a feature — it's the business-adapter that turns "
                  "a restaurant platform into any service business.",
        bullets=[
            ("Restaurants first.", "The hardest vertical — kitchen, tables, delivery, "
             "thin margins. If it works here, it works anywhere."),
            ("Salons, gyms, clinics next.", "Same engine, remapped vocabulary and "
             "permissions. No fork, no second product to maintain."),
            ("Franchise-native.", "Franchise → locations with config inheritance, "
             "menu-template sync, and aggregated analytics built in."),
            ("Compounding advantage.", "Every feature we ship for restaurants ships "
             "for all verticals at once — our roadmap moves N× faster."),
        ],
        page_num=6)

    # 07 — Market
    market_slide(prs,
        eyebrow="Market",
        title="A large, under-served SMB base",
        tiers=[
            ("TAM", "~$25B+", "Global POS & business-management software for service "
             "SMBs, growing toward ~$40B by 2030 (industry estimates)."),
            ("SAM", "~$3–4B", "India + emerging-market restaurants, salons, gyms & "
             "clinics needing an integrated, compliant platform."),
            ("SOM", "$20–50M ARR", "A credible 5-year wedge: tens of thousands of "
             "outlets at SaaS + payments monetization."),
        ],
        note="Figures are directional industry estimates for a pre-seed thesis, not "
             "audited market data — to be firmed up with primary research.",
        page_num=7)

    # 08 — Business model
    bullets_slide(prs,
        eyebrow="Business model",
        title="Priced so any SMB can start today",
        lead_note="Petpooja bundles each outlet into a ~₹10–13k/year plan, but most shops "
                  "use a fraction of it. We sell features à la carte — start at a fraction "
                  "of that, pay more as you grow.",
        bullets=[
            ("Modular pricing.", "Pick only what you need — POS alone, or add inventory, "
             "loyalty, delivery, tax. Already enforced by the platform's feature-gating."),
            ("Lowest entry point.", "A single module costs a fraction of Petpooja's "
             "~₹10–13k/year bundle — affordable for a brand-new outlet. Lower the barrier, "
             "win volume."),
            ("Revenue grows with the customer.", "As they switch on modules and add "
             "outlets, spend rises gradually — net expansion, low churn, no big upfront ask."),
            ("Payments on top.", "Take-rate on transactions through built-in gateways "
             "scales with GMV — a second engine layered over the subscription."),
        ],
        page_num=8)

    # 09 — Go to market
    bullets_slide(prs,
        eyebrow="Go to market",
        title="Win the hard vertical, then fan out",
        bullets=[
            ("Design partners first.", "Onboard a handful of restaurants hands-on; turn "
             "them into references and case studies (target: first 10 outlets)."),
            ("Founder-led local sales.", "City-by-city density beats thin national "
             "spread — win a cluster, let word of mouth and franchises compound."),
            ("Product-led online ordering.", "Every store's public QR / order page is a "
             "branded, viral surface that markets the platform for us."),
            ("Vertical expansion.", "Reuse the same GTM playbook for salons and gyms "
             "once restaurant retention is proven."),
        ],
        page_num=9)

    # 10 — Competition / why we win
    bullets_slide(prs,
        eyebrow="Competition",
        title="Why we win",
        lead_note="The market splits into global suites that ignore India and local "
                  "point tools that solve one box each. We're the integrated middle.",
        bullets=[
            ("vs. global POS suites (Square, Toast).",
             "We're built for UPI, GST/e-invoicing and DPDPA from day one — not bolted on."),
            ("vs. Petpooja / Posist.",
             "Start cheaper and pick features à la carte, not a forced bundle — yet still "
             "span POS + payments + loyalty + delivery + tax as they grow."),
            ("vs. horizontal SaaS.",
             "Vertical depth — kitchen, franchise, compliance — that generic tools can't match."),
            ("Our unfair advantage.",
             "Multi-vertical from one codebase + diligence-grade correctness already built."),
        ],
        page_num=10)

    # 11 — Moat / engineering & compliance
    feature_grid_slide(prs,
        eyebrow="The moat",
        title="Diligence-grade, not a prototype",
        items=[
            ("Money paths, proven",
             "Price-manipulation, double-charge, refund-race and oversell bugs fixed "
             "and covered by 39 money-path & webhook tests."),
            ("Tenant isolation",
             "Structural Prisma isolation layer + 32 tests — one forgotten filter can't "
             "leak data across businesses."),
            ("Compliance built in",
             "AES-256-GCM PII encryption, GDPR/DPDPA erasure, export, retention and "
             "consent — for staff and end-customers."),
            ("Secure by default",
             "Better Auth (2FA, OTP), signed + idempotent webhooks across three "
             "providers, global validation, audit logging."),
            ("Real production plumbing",
             "37 migrations, health checks, rate limiting, BullMQ queues, sanitizing "
             "exception filter, env-var startup validation."),
            ("Clean architecture",
             "40+ NestJS modules, self-rated 8.2/10 in internal review — built to be "
             "handed to a growing team."),
        ],
        page_num=11)

    # 12 — Status / traction substitute
    metrics_slide(prs,
        eyebrow="Where we are",
        title="Built and diligence-ready — pre-launch",
        metrics=[
            ("40+", "Backend feature modules shipped"),
            ("50+", "Data models, multi-tenant scoped"),
            ("4", "Verticals from one codebase"),
            ("70+", "Money-path & isolation tests passing"),
        ],
        page_num=12)

    # 13 — Vision: AI assistant (upcoming)
    bullets_slide(prs,
        eyebrow="Vision · Upcoming",
        title="Next: an AI assistant that runs the back-office",
        lead_note="Every module already exposes clean, structured data and actions — so "
                  "an AI assistant can sit on top and operate the whole business by chat.",
        bullets=[
            ("Ask your business anything.", "“How did last weekend compare?” “What's "
             "running low?” — natural-language answers over live POS, inventory and sales."),
            ("Act, not just report.", "Reorder stock, change a price, launch a campaign, "
             "draft the GST filing — the assistant executes across modules, not just chats."),
            ("Built on MCP tools.", "Each module is exposed as a typed MCP tool, so the "
             "assistant plugs into real platform actions — and the owner's WhatsApp, "
             "email and accounting."),
            ("Why we can build it.", "The hard part is done: 40+ modules with clean APIs "
             "and multi-tenant guardrails. The assistant is a thin layer, not a rebuild."),
        ],
        page_num=13)

    # 14 — Roadmap
    bullets_slide(prs,
        eyebrow="Roadmap",
        title="From built to booked",
        bullets=[
            ("Now → 3 months.", "Sign DPAs, finish mobile polish, onboard first "
             "design-partner restaurants, harden the live-demo surface."),
            ("3 → 9 months.", "First 25–50 paying outlets, prove retention and "
             "payments take-rate, publish case studies."),
            ("9 → 18 months.", "Open the second vertical (salons/gyms), scale one "
             "city to density, ship the AI-assistant beta, reach a repeatable GTM motion."),
            ("The seed milestone.", "Clear product-market fit signal in restaurants + "
             "early multi-vertical proof → raise a seed on real metrics."),
        ],
        page_num=14)

    # 14 — Team (solo founder)
    bullets_slide(prs,
        eyebrow="Team",
        title="Founder",
        bullets=[
            ("Rohit Kushwaha — Founder & CEO.", "Designed and built the entire "
             "platform end-to-end: 40+ backend modules, multi-tenant architecture, "
             "money-path correctness and the compliance layer."),
            ("Solo — and that's the signal.", "One founder shipped what usually takes "
             "a team, with diligence-grade quality. Proof of execution velocity, not a "
             "gap to fill."),
            ("Founder-market fit.", "My brother owns a café — I've watched him lose "
             "hours and money to the exact six-tool chaos ocopus removes. I'm building "
             "it first for people like him."),
            ("First hires with the raise.", "1–2 engineers to accelerate the roadmap "
             "and stand up the second vertical; advisors in payments and SaaS GTM."),
        ],
        page_num=15)

    # 15 — The ask
    bullets_slide(prs,
        eyebrow="The ask",
        title="Raising [ ₹ / $ amount ] pre-seed",
        lead_note="18 months of runway to get from a finished product to proven, "
                  "repeatable, paying demand.",
        bullets=[
            ("~50% Go-to-market.", "Founder-led sales, design-partner onboarding, and "
             "the first city's density push."),
            ("~30% Engineering.", "1–2 hires to accelerate the roadmap and stand up "
             "the second vertical."),
            ("~15% Compliance & infra.", "DPAs, security review, production hosting, "
             "observability and support."),
            ("~5% Buffer.", "Runway contingency to hit the seed milestone without a "
             "bridge."),
        ],
        page_num=16)

    # 16 — Close
    chapter_close(prs,
        message="Built. Compliant. Ready to sell.",
        contact="Rohit Kushwaha   ·   rohitk290106@gmail.com   ·   [ website ]\n"
                "Let's talk about the first hundred outlets.")

    out = "RestaurantPro-PitchDeck.pptx"
    prs.save(out)
    print(f"[ok] Saved {out}  ({len(prs.slides._sldIdLst)} slides)")


if __name__ == "__main__":
    main()
