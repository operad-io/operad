#!/usr/bin/env bun
/**
 * A child process for the plugin store schema test: it opens the store at
 * OPERAD_PLUGIN_STORE_ROOT, which migrates an older file to this build's schema
 * version, then closes it.
 */
import { SqlitePluginStore } from "../../src/plugin/sqlite-store.ts";

const root = process.env.OPERAD_PLUGIN_STORE_ROOT;
if (root === undefined || root.length === 0) {
  process.stderr.write("missing OPERAD_PLUGIN_STORE_ROOT\n");
  process.exit(2);
}

const store = new SqlitePluginStore({ root, follow: false, onLog: () => {} });
store.close();
