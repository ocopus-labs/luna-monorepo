import { READ_CACHE_SCHEMA_HASH } from '@ocopus/contract';
import { READ_PROJECTION_VERSION } from '@ocopus/domain/browser';
import { READ_SCHEMA } from '../local/store';

/**
 * The read cache's buster (A6, D-R4): the build's **data** version, not its
 * git SHA. It moves when the envelope (`READ_SCHEMA`), a persisted
 * projection (`READ_PROJECTION_VERSION`) or a class-A response schema
 * (`READ_CACHE_SCHEMA_HASH`, stamped by `contract:generate`) changes, so an
 * ordinary deploy keeps every device's cache warm.
 */
export const READ_CACHE_VERSION = `s${READ_SCHEMA}.p${READ_PROJECTION_VERSION}.${READ_CACHE_SCHEMA_HASH}`;
