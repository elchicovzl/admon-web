import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { sendMock } = vi.hoisted(() => ({ sendMock: vi.fn() }))
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn(function S3Client() {
    return { send: sendMock }
  }),
  GetObjectCommand: vi.fn(function GetObjectCommand(input: unknown) {
    return { input }
  }),
}))

import { GET } from '../route'

const get = (key: string) => GET(new NextRequest(`http://localhost/api/blog-image?key=${encodeURIComponent(key)}`))

function object(contentType: string) {
  return { ContentType: contentType, Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) } }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.stubEnv('R2_ACCOUNT_ID', 'acc')
  vi.stubEnv('R2_ACCESS_KEY_ID', 'id')
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'secret')
  vi.stubEnv('R2_BUCKET_NAME', 'bucket')
  sendMock.mockResolvedValue(object('image/webp'))
})

describe('GET /api/blog-image (S5)', () => {
  it('serves a blog image with nosniff', async () => {
    const res = await get('blog/post-1/cover.webp')

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it.each([
    'blog/../clients/c1/procesos/eps/cedula.pdf',
    'blog/./../clients/x.pdf',
    'blog//clients/x.pdf',
    'blog\\..\\clients\\x.pdf',
    'clients/c1/x.pdf',
    'blog/',
    'blog/%2e%2e/clients/x.pdf',
  ])('rejects %s without touching storage', async (key) => {
    const res = await get(key)

    expect(res.status).toBe(400)
    expect(sendMock).not.toHaveBeenCalled()
  })

  it.each(['text/html', 'image/svg+xml', 'application/pdf', ''])('never serves a %s object, even under blog/', async (type) => {
    sendMock.mockResolvedValue(object(type))

    const res = await get('blog/post-1/x.webp')

    expect(res.status).toBe(404)
  })
})
