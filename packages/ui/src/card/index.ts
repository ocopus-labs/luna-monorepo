import Root from './CardRoot.svelte';
import Header from './CardHeader.svelte';
import Title from './CardTitle.svelte';
import Description from './CardDescription.svelte';
import Content from './CardContent.svelte';
import Footer from './CardFooter.svelte';

/**
 * A bordered container. **Use sparingly** (design rule, docs/frontend/design/
 * auth-onboarding.md §5a): group with whitespace, headings and hairline
 * dividers first. A card is only for an object that is genuinely discrete,
 * selectable or draggable (a table on a floor plan, a product tile in the
 * POS grid). Never wrap a form section, a list row or a stat in one, and
 * never put a card inside a card.
 */
export const Card = { Root, Header, Title, Description, Content, Footer };
