/**
 * The pure commission arithmetic (moved here from the commission module so
 * order code can use it without depending on the salon pack; TAX-2 / BND-2),
 * and (RX-20) what a return reverses.
 */
export * from './commission.calculator';
export * from './commission-reversal';
