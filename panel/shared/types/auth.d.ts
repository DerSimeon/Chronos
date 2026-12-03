declare module '#auth-utils' {
  interface User {
    id: string
    username: string
    role: 'admin' | 'operator' | 'viewer'
  }
}

export {}
