/**
 * The literal sample data the chart stories draw (VIZ-5, VIZ-6), for the
 * web's chart gallery (`/admin/dev/charts`, VIZ-7). Deterministic (no
 * `Math.random`, fixed instants) so the stories' visual baselines and the
 * gallery show the same pictures. Not for product screens: they draw
 * server figures.
 */
export * as geoSamples from './geo-data';
export * as gridSamples from './time-stats-data';
export * as timeSamples from './time-stats-more';
