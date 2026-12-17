declare namespace Cloudflare {
  interface Env {
    FILES: R2Bucket;
    KINOPOISK_API_KEY?: string;
    REGISTRATION_INVITE_HASH?: string;
    RENFLIX_STORAGE_CAPACITY_BYTES?: string;
    RENFLIX_ADMIN_USER_ID?: string;
    RENFLIX_ADMIN_EMAIL?: string;
    RENFLIX_SITE_ORIGIN?: string;
  }
}
