import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { sendMock, authMock } = vi.hoisted(() => ({ sendMock: vi.fn(), authMock: vi.fn() }))
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn(function S3Client() {
    return { send: sendMock }
  }),
  PutObjectCommand: vi.fn(function PutObjectCommand(input: unknown) {
    return { input }
  }),
}))
vi.mock('@/lib/auth/auth', () => ({ auth: authMock }))

import { POST } from '../route'

function upload(fields: { name?: string; type?: string; postId?: string; kind?: string }) {
  const form = new FormData()
  form.append('file', new File([new Uint8Array([1, 2, 3])], fields.name ?? 'foto.png', { type: fields.type ?? 'image/png' }))
  if (fields.postId !== undefined) form.append('postId', fields.postId)
  if (fields.kind !== undefined) form.append('type', fields.kind)
  return POST(new NextRequest('http://localhost/api/upload/blog', { method: 'POST', body: form }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.stubEnv('R2_ACCOUNT_ID', 'acc')
  vi.stubEnv('R2_ACCESS_KEY_ID', 'id')
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'secret')
  vi.stubEnv('R2_BUCKET_NAME', 'bucket')
  authMock.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER' } })
  sendMock.mockResolvedValue({})
})

describe('POST /api/upload/blog: keys the public image proxy can serve', () => {
  it('takes the extension from the validated image type, never from the file name', async () => {
    const res = await upload({ name: 'mi foto ñandú', type: 'image/jpeg', postId: 'cmabc123', kind: 'featured' })

    expect(res.status).toBe(200)
    const key = (sendMock.mock.calls[0][0] as { input: { Key: string } }).input.Key
    expect(key).toMatch(/^blog\/cmabc123\/featured-\d+\.jpg$/)
  })

  it.each([
    ['image/png', 'png'],
    ['image/webp', 'webp'],
    ['image/gif', 'gif'],
  ])('maps %s to .%s', async (type, ext) => {
    await upload({ type, postId: 'cmabc123', kind: 'content' })

    const key = (sendMock.mock.calls[0][0] as { input: { Key: string } }).input.Key
    expect(key).toMatch(new RegExp(`^blog/cmabc123/content-\\d+\\.${ext}$`))
  })

  it('without post id or type, stores under blog/temp as content', async () => {
    const res = await upload({})

    expect(res.status).toBe(200)
    const key = (sendMock.mock.calls[0][0] as { input: { Key: string } }).input.Key
    expect(key).toMatch(/^blog\/temp\/content-\d+\.png$/)
  })

  it.each([
    { postId: '../clients/c1', kind: 'content' },
    { postId: 'cmabc123', kind: '../x' },
    { postId: 'a/b', kind: 'content' },
  ])('rejects an unsafe post id or type: %o', async (fields) => {
    const res = await upload(fields)

    expect(res.status).toBe(400)
    expect(sendMock).not.toHaveBeenCalled()
  })
})
