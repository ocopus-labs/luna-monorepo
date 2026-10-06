import Root from './TableRoot.svelte';
import Header from './TableHeader.svelte';
import Body from './TableBody.svelte';
import Row from './TableRow.svelte';
import Head from './TableHead.svelte';
import Cell from './TableCell.svelte';

/**
 * A dense, keyboard-navigable data table on the page surface: hairline rows,
 * no surrounding box, numerals right-aligned in tabular figures.
 */
export const Table = { Root, Header, Body, Row, Head, Cell };
