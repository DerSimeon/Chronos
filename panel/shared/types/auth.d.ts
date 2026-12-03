declare module '#auth-utils' {
  interface User {
    id: string
    username: string
    role: 'admin' | 'operator' | 'viewer'
    displayName: string | null
    /** null until the user picks one (first sign-in). */
    locale: 'en' | 'de' | null
  }
}

export {}
