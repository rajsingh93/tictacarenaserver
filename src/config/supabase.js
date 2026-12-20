'use strict';

const { createClient } = require('@supabase/supabase-js');
const env = require('./env');

function unconfiguredError() {
  return new Error('Database client is not configured (missing SUPABASE_URL or API key)');
}

function makeFallbackBuilder() {
  const errResult = { data: null, error: { message: unconfiguredError().message }, count: null };
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') {
          return (onFulfilled, onRejected) => Promise.resolve(errResult).then(onFulfilled, onRejected);
        }
        return () => proxy;
      }
    }
  );
  return proxy;
}

/**
 * Lazily initialize a Supabase client so missing/invalid DB configuration
 * never blocks container boot and Cloud Run port binding.
 */
function createLazyClient(getKey, options) {
  let instance = null;
  let initError = null;

  function resolveClient() {
    if (instance) return instance;
    if (initError) return null;
    const key = getKey();
    if (!env.supabaseUrl || !key) {
      return null;
    }
    try {
      instance = createClient(env.supabaseUrl, key, options);
      return instance;
    } catch (error) {
      initError = error;
      console.error('[supabase] Initialization failed:', error.message);
      return null;
    }
  }

  return new Proxy(
    {},
    {
      get(_target, prop) {
        const client = resolveClient();
        if (!client) {
          if (prop === 'from' || prop === 'rpc') return () => makeFallbackBuilder();
          if (prop === 'auth') {
            return new Proxy(
              {},
              {
                get() {
                  return async () => ({ data: { user: null, session: null }, error: unconfiguredError() });
                }
              }
            );
          }
          return undefined;
        }
        const value = client[prop];
        return typeof value === 'function' ? value.bind(client) : value;
      }
    }
  );
}

const admin = createLazyClient(() => env.supabaseServiceKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
    detectSessionInUrl: false
  },
  global: {
    headers: { 'X-Client-Info': 'tictacarena-backend' }
  }
});

const authClient = createLazyClient(() => env.supabaseAnonKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
    detectSessionInUrl: false
  },
  global: {
    headers: { 'X-Client-Info': 'tictacarena-backend-auth' }
  }
});

module.exports = { admin, authClient };
