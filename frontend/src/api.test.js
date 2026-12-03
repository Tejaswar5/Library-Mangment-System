import { afterEach, describe, expect, it, vi } from 'vitest'
import { login } from './api'

describe('API network errors', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('explains how to restore the backend connection when fetch cannot reach the server', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

    await expect(login({ email: 'reader@example.test', password: 'test-password' }))
      .rejects.toThrow('Cannot reach the LibraCore server. Make sure the backend is running on port 8000, then retry.')
  })

  it('explains when the development proxy cannot reach the backend', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: vi.fn().mockRejectedValue(new Error('Bad Gateway')),
    }))

    await expect(login({ email: 'reader@example.test', password: 'test-password' }))
      .rejects.toThrow('Cannot reach the LibraCore server. Make sure the backend is running on port 8000, then retry.')
  })
})
