<?php

/**
 * Your base production configuration goes in this file. Environment-specific
 * overrides go in their respective config/environments/{WP_ENV}.php file.
 *
 * A good default policy is to deviate from the production config as little as
 * possible. Try to define as much of your configuration in this file as you
 * can.
 */

use Roots\WPConfig\Config;

use function Env\env;

// CONVERT_* + STRIP_QUOTES + LOCAL_FIRST
Env\Env::$options
    = Env\Env::CONVERT_BOOL
    | Env\Env::CONVERT_NULL
    | Env\Env::CONVERT_INT
    | Env\Env::STRIP_QUOTES
    | Env\Env::LOCAL_FIRST;

/**
 * Directory containing all of the site's files
 *
 * @var string
 */
$root_dir = dirname(__DIR__);

/**
 * Document Root
 *
 * @var non-falsy-string
 */
$webroot_dir = $root_dir . '/web';

/**
 * Use Dotenv to set required environment variables and load .env file in root
 * .env.local will override .env if it exists
 */
if (file_exists($root_dir . '/.env')) {
    $env_files = file_exists($root_dir . '/.env.local')
        ? ['.env', '.env.local']
        : ['.env'];

    $repository = Dotenv\Repository\RepositoryBuilder::createWithNoAdapters()
        ->addAdapter(Dotenv\Repository\Adapter\EnvConstAdapter::class)
        ->addAdapter(Dotenv\Repository\Adapter\PutenvAdapter::class)
        ->immutable()
        ->make();

    $dotenv = Dotenv\Dotenv::create($repository, $root_dir, $env_files, false);
    $dotenv->load();

    $dotenv->required(['WP_HOME', 'WP_SITEURL']);
    if (!env('DATABASE_URL')) {
        $dotenv->required(['DB_NAME', 'DB_USER', 'DB_PASSWORD']);
    }
}

/**
 * Set up our global environment constant and load its config first
 * Default: production
 */
define('WP_ENV', env('WP_ENV') ?: 'production');

/**
 * Set WP_ENVIRONMENT_TYPE if not already defined
 */
if (!defined('WP_ENVIRONMENT_TYPE')) {
    $wp_environment_type = env('WP_ENVIRONMENT_TYPE');

    if ($wp_environment_type) {
        Config::define('WP_ENVIRONMENT_TYPE', $wp_environment_type);
    } elseif (in_array(WP_ENV, ['production', 'staging', 'development', 'local'], true)) {
        Config::define('WP_ENVIRONMENT_TYPE', WP_ENV);
    }
}

/**
 * Set WP_DEVELOPMENT_MODE if explicitly configured
 */
if (!defined('WP_DEVELOPMENT_MODE')) {
    $wp_development_mode = env('WP_DEVELOPMENT_MODE');

    if ($wp_development_mode) {
        Config::define('WP_DEVELOPMENT_MODE', $wp_development_mode);
    }
}

/**
 * URLs
 */
Config::define('WP_HOME', env('WP_HOME'));
Config::define('WP_SITEURL', env('WP_SITEURL'));

/**
 * Custom Content Directory
 */
Config::define('CONTENT_DIR', '/app');
Config::define('WP_CONTENT_DIR', $webroot_dir . Config::get('CONTENT_DIR'));
Config::define('WP_CONTENT_URL', Config::get('WP_HOME') . Config::get('CONTENT_DIR'));

/**
 * DB settings
 */
if (env('DB_SSL')) {
    Config::define('MYSQL_CLIENT_FLAGS', MYSQLI_CLIENT_SSL);
}

Config::define('DB_NAME', env('DB_NAME'));
Config::define('DB_USER', env('DB_USER'));
Config::define('DB_PASSWORD', env('DB_PASSWORD'));
Config::define('DB_HOST', env('DB_HOST') ?: 'localhost');
Config::define('DB_CHARSET', 'utf8mb4');
Config::define('DB_COLLATE', '');
$table_prefix = env('DB_PREFIX') ?: 'wp_';

if (env('DATABASE_URL')) {
    $dsn = (object) parse_url(env('DATABASE_URL'));

    Config::define('DB_NAME', substr($dsn->path, 1));
    Config::define('DB_USER', $dsn->user);
    Config::define('DB_PASSWORD', isset($dsn->pass) ? $dsn->pass : null);
    Config::define('DB_HOST', isset($dsn->port) ? "{$dsn->host}:{$dsn->port}" : $dsn->host);
}

/**
 * Authentication Unique Keys and Salts
 */
Config::define('AUTH_KEY', env('AUTH_KEY'));
Config::define('SECURE_AUTH_KEY', env('SECURE_AUTH_KEY'));
Config::define('LOGGED_IN_KEY', env('LOGGED_IN_KEY'));
Config::define('NONCE_KEY', env('NONCE_KEY'));
Config::define('AUTH_SALT', env('AUTH_SALT'));
Config::define('SECURE_AUTH_SALT', env('SECURE_AUTH_SALT'));
Config::define('LOGGED_IN_SALT', env('LOGGED_IN_SALT'));
Config::define('NONCE_SALT', env('NONCE_SALT'));

/**
 * Custom Settings
 */
Config::define('AUTOMATIC_UPDATER_DISABLED', true);
Config::define('DISABLE_WP_CRON', env('DISABLE_WP_CRON') ?: false);
Config::define('WP_DEBUG', env('WP_DEBUG') ?: false);
Config::define('GRAPHQL_DEBUG', env('GRAPHQL_DEBUG') ?: false);

/**
 * Media uploads on Cloudflare R2 (Human Made S3 Uploads; gq-config
 * points it at S3_UPLOADS_ENDPOINT). Without the bucket and credentials,
 * uploads stay on the server; S3_UPLOADS_BUCKET_URL alone (e.g. locally)
 * serves media missing from the local uploads directory from the bucket.
 */
$s3_uploads_bucket = trim((string) env('S3_UPLOADS_BUCKET'));
$s3_uploads_key = trim((string) env('S3_UPLOADS_KEY'));
$s3_uploads_secret = trim((string) env('S3_UPLOADS_SECRET'));

if ($s3_uploads_bucket !== '' && $s3_uploads_key !== '' && $s3_uploads_secret !== '') {
    Config::define('S3_UPLOADS_BUCKET', $s3_uploads_bucket);
    Config::define('S3_UPLOADS_KEY', $s3_uploads_key);
    Config::define('S3_UPLOADS_SECRET', $s3_uploads_secret);
    Config::define('S3_UPLOADS_REGION', 'auto');

    if (trim((string) env('S3_UPLOADS_ENDPOINT')) !== '') {
        Config::define('S3_UPLOADS_ENDPOINT', trim((string) env('S3_UPLOADS_ENDPOINT')));
    }
}

if (trim((string) env('S3_UPLOADS_BUCKET_URL')) !== '') {
    Config::define('S3_UPLOADS_BUCKET_URL', trim((string) env('S3_UPLOADS_BUCKET_URL')));
}

// The headless frontend's URL for this environment. When set, it replaces
// GETQUICK → Options → Frontend (gq-config's `frontend_url`).
if (env('GETQUICK_FRONTEND_URL')) {
    Config::define('GETQUICK_FRONTEND_URL', env('GETQUICK_FRONTEND_URL'));
}

// The key this CMS signs its publication events to the Frontend with (the
// getquick/gq-content plugin). Without it, publishing doesn't refresh the
// Frontend; in production each publication records why.
if (env('PUBLICATION_EVENT_SECRET')) {
    Config::define('PUBLICATION_EVENT_SECRET', env('PUBLICATION_EVENT_SECRET'));
}

// The Site its events are for: gq.ops.json's project, the identity the
// Frontend's content runtime accepts (apps/frontend/src/lib/content.ts).
Config::define('GQ_CONTENT_SITE_ID', '{{project}}');

// Sign-in and the admin only over HTTPS, outside development (DDEV's local
// HTTPS isn't assumed). Ploi's sites and Cloudflare serve HTTPS.
if (WP_ENV !== 'development') {
    Config::define('FORCE_SSL_ADMIN', true);
}

// The theme WordPress's installer activates, and falls back to when the
// active one breaks: getquick-theme, not core's default (twentytwentyfive),
// which no Site installs. The deploy activates the Site's theme
// (deploy/ploi/admin.d/10-theme.sh) and requires getquick-theme installed.
Config::define('WP_DEFAULT_THEME', 'getquick-theme');

// Disable the plugin and theme file editor in the admin
Config::define('DISALLOW_FILE_EDIT', true);

// Disable plugin and theme updates and installation from the admin
Config::define('DISALLOW_FILE_MODS', true);

// Limit the number of post revisions
Config::define('WP_POST_REVISIONS', env('WP_POST_REVISIONS') ?? true);

// Disable script concatenation
Config::define('CONCATENATE_SCRIPTS', false);

/**
 * Debugging Settings
 */
Config::define('WP_DEBUG_DISPLAY', false);
Config::define('WP_DEBUG_LOG', false);
Config::define('SCRIPT_DEBUG', false);
ini_set('display_errors', '0');

/**
 * PHP's error log goes to a file, not to PHP-FPM's FastCGI stderr. With no
 * error_log set, PHP-FPM sends every logged warning to nginx on the FastCGI
 * stream, nginx adds it to the response's header buffer, and enough of them
 * on one request (a block-rich GraphQL page) fail it with "upstream sent too
 * big header" (a 502). On Ploi the file is the site's logs/php-error.log
 * (deploy/ploi/admin.sh creates the directory and rotates the file);
 * PHP_ERROR_LOG names another file. Requests only: WP-CLI keeps writing its
 * warnings to the terminal, and development keeps WP_DEBUG_LOG's debug.log.
 * When the directory doesn't exist, PHP's own default stays.
 */
if (PHP_SAPI !== 'cli' && WP_ENV !== 'development') {
    $php_error_log = trim((string) env('PHP_ERROR_LOG'))
        ?: dirname($root_dir, 2) . '/logs/php-error.log';

    if (is_dir(dirname($php_error_log))) {
        ini_set('log_errors', '1');
        ini_set('error_log', $php_error_log);
    }
}

/**
 * Allow WordPress to detect HTTPS when used behind a reverse proxy or a load balancer
 * See https://codex.wordpress.org/Function_Reference/is_ssl#Notes
 */
if (isset($_SERVER['HTTP_X_FORWARDED_PROTO']) && $_SERVER['HTTP_X_FORWARDED_PROTO'] === 'https') {
    $_SERVER['HTTPS'] = 'on';
}

$env_config = __DIR__ . '/environments/' . WP_ENV . '.php';

if (file_exists($env_config)) {
    require_once $env_config;
}

Config::apply();

/**
 * Bootstrap WordPress
 */
if (!defined('ABSPATH')) {
    define('ABSPATH', $webroot_dir . '/wp/');
}
