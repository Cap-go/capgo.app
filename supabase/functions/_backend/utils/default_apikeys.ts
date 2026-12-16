import { createDefaultApiKeys } from './queries.generated.ts'

/**
 * SQL used by createApiKey() to provision the three default API keys of a user
 * (`$1` = user id) together with their RBAC role bindings.
 *
 * Default keys run with the service connection, which bypasses the
 * caller-rank checks applied to user-initiated role bindings. The keys must
 * therefore never be granted more than their owner holds:
 *
 * - every candidate binding (key, role, scope) is kept only when the owner
 *   holds every permission of that role (including its role_hierarchy
 *   children) at the same org/app scope, checked with rbac_has_permission();
 * - "default org admin" gets org_admin only where the owner already has all
 *   org_admin permissions (org_admin / org_super_admin). In other orgs it
 *   mirrors the owner's own highest-priority org-scoped role instead;
 * - "default app uploader" / "default app reader" get org_member and
 *   app_uploader / app_reader only where the owner already has those rights;
 * - apps are locked for the statement, so a concurrently deleted app is
 *   skipped rather than violating the role_bindings app_id foreign key;
 * - a binding never outlives the owner's own rights: when a permission of the
 *   role is only granted to the owner by expiring bindings, the key binding
 *   expires when the earliest such permission does.
 */
export const CREATE_DEFAULT_API_KEYS_SQL = createDefaultApiKeys.sql
export { createDefaultApiKeys }
