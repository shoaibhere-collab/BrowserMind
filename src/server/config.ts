export const config = {
  host:
    process.env.HOST?.trim() || '127.0.0.1',
  port: Number(process.env.PORT ?? 3000),
  authToken: process.env.AUTH_TOKEN?.trim() || undefined
}

export type Config = typeof config
