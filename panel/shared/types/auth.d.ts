declare module '#auth-utils' {
  interface User {
    id: string
    username: string
    /** Role name: built-in (admin, operator, viewer) or custom. */
    role: string
    displayName: string | null
    /** null until the user picks one (first sign-in). */
    locale: 'en' | 'de' | null
    /** The role's scopes when the session was last refreshed (UI only; the API checks the database). */
    scopes: string[]
  }
}

export {}
