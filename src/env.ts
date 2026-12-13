import { defineEnvVars } from '@sveltejs/kit/env';

/** Public connection settings are built into the client; secrets stay runtime-only. */
export const variables = defineEnvVars({
	PUBLIC_SUPABASE_URL: { public: true, static: true },
	PUBLIC_SUPABASE_ANON_KEY: { public: true, static: true },
	// Optional, and deliberately not in the repo: a checkout built without it
	// reports to no Sentry project (see $lib/util/sentry-dsn).
	PUBLIC_SENTRY_DSN: { public: true, static: true, schema: (value) => value },
	OPENAI_ADS_CONVERSIONS_API_KEY: { schema: (value) => value },
	OPENAI_API_KEY: { schema: (value) => value },
	PDF_IMPORT_SYSTEM_MODEL: { schema: (value) => value },
	ANTHROPIC_API_KEY: { schema: (value) => value },
	SUPABASE_SERVICE_ROLE_KEY: { schema: (value) => value }
});
