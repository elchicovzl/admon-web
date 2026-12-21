import { NextRequest, NextResponse } from 'next/server'
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3'

function getR2Client() {
  const accountId = process.env.R2_ACCOUNT_ID
  const accessKeyId = process.env.R2_ACCESS_KEY_ID
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY

  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error('Cloudflare R2 credentials not configured')
  }

  return new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  })
}

/**
 * Public proxy for blog images. The key must be a plain path under `blog/`: segments of
 * letters, digits, `.`, `_` and `-`, never `.`/`..`, empty segments, backslashes or `%`, so it
 * cannot reach client documents stored in the same bucket.
 */
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/

function isSafeBlogKey(key: string): boolean {
  const segments = key.split('/')
  if (segments[0] !== 'blog' || segments.length < 2) return false
  return segments.slice(1).every((segment) => SAFE_SEGMENT.test(segment) && segment !== '.' && segment !== '..')
}

/** Only what blog uploads accept (app/api/upload/blog): never HTML or SVG from the app's origin. */
const SERVABLE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

export async function GET(request: NextRequest) {
  try {
    const key = request.nextUrl.searchParams.get('key')

    if (!key || !isSafeBlogKey(key)) {
      return new NextResponse(null, { status: 400 })
    }

    const r2Client = getR2Client()
    const command = new GetObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME!,
      Key: key,
    })

    const response = await r2Client.send(command)

    const contentType = response.ContentType?.split(';')[0].trim().toLowerCase() ?? ''
    if (!response.Body || !SERVABLE_TYPES.has(contentType)) {
      return new NextResponse(null, { status: 404 })
    }

    const arrayBuffer = await response.Body.transformToByteArray()

    return new NextResponse(arrayBuffer, {
      headers: {
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
      },
    })
  } catch (error) {
    console.error('Blog image fetch error:', error)
    return new NextResponse(null, { status: 404 })
  }
}
