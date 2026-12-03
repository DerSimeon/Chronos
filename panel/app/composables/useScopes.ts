/** Scope check for the signed-in user (UI only; the API enforces). */
export function useScopes() {
  const { user } = useUserSession()
  return { can: (scope: Scope) => !!user.value && ROLE_SCOPES[user.value.role].includes(scope) }
}
