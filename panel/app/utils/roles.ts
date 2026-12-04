export interface RoleDto {
  name: string
  description: string
  scopes: string[]
  builtin: boolean
  /** admin: always every scope, not editable. */
  locked: boolean
  userCount: number
}

/** Translated name for built-in roles, the name itself for custom ones. */
export function roleLabel(t: (key: string) => string, name: string) {
  return (BUILTIN_ROLES as readonly string[]).includes(name) ? t(`role.${name}`) : name
}
