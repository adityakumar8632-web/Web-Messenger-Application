export const SERVICE_NAME = 'secure-business-group-chat-server';
export const API_PREFIX = '/api/v1';

/** Product contract hard limits */
export const MAX_ACTIVE_GROUP_MEMBERS = 100;
export const DEFAULT_PAGINATION_LIMIT = 50;
export const MAX_PAGINATION_LIMIT = 100;
export const MAX_PASSWORD_LENGTH = 128;
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_KEY_PACKAGES_PER_UPLOAD = 100;
export const MAX_SOCKETS_PER_DEVICE = 3;

export const REQUEST_ID_HEADER = 'x-request-id';
export const METRICS_TOKEN_HEADER = 'x-metrics-token';
export const REFRESH_COOKIE_NAME = 'gc_refresh_token';
export const CSRF_HEADER_NAME = 'x-csrf-protected';

export const MLS_PROTOCOL_VERSION = 'mls10';
