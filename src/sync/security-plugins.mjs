// The WordPress.org security plugins every Site's CMS installs and activates,
// whatever its variant: Two Factor and its WebAuthn provider (security keys
// and passkeys). blueprint/templates/fragments/cms-security-composer.keys.json
// is the pin: gq sync sets it in each Site's apps/cms/composer.json (both
// CMS skeletons start with it), and the managed deploy/ploi/admin.sh
// activates each plugin, in this order (the provider needs Two Factor), on
// every deploy once WordPress is installed. Requiring two factors for
// privileged roles is GQ Config's.
import securityKeys from "../../blueprint/templates/fragments/cms-security-composer.keys.json" with { type: "json" };

const PREFIX = "wp-plugin/";

/** Composer package names, in activation order. */
export const SECURITY_PACKAGES = Object.freeze(Object.keys(securityKeys.require));

for (const name of SECURITY_PACKAGES) {
  if (!name.startsWith(PREFIX)) {
    throw new Error(`The blueprint's security plugin ${name} isn't a ${PREFIX}* package.`);
  }
}

/** WordPress plugin slugs, in activation order. */
export const SECURITY_PLUGINS = Object.freeze(
  SECURITY_PACKAGES.map((name) => name.slice(PREFIX.length)),
);
