import { Resend } from 'resend'
import { render } from '@react-email/render'
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3'
import OtpEmail from '@/emails/otp-email'
import LoginSuccessEmail from '@/emails/login-success-email'
import AffiliationCompletedEmail from '@/emails/affiliation-completed-email'
import SubProcessReturnedEmail from '@/emails/subprocess-returned-email'
import { escapeHtml } from '@/lib/utils/html-escape'

// Lazy singleton: never construct at module load — RESEND_API_KEY is a runtime
// secret and is absent during `next build` (collect-page-data would throw).
let _resend: Resend | null = null

function getResendClient(): Resend {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    throw new Error('RESEND_API_KEY not configured')
  }
  if (!_resend) {
    _resend = new Resend(apiKey)
  }
  return _resend
}

const FROM_EMAIL = process.env.RESEND_FROM_EMAIL || 'Administración Segura Web <onboarding@resend.dev>'

interface EmailAttachment {
  filename: string
  content: Buffer
  contentType?: string
}

interface EmailOptions {
  to: string
  cc?: string[]
  subject: string
  html: string
  replyTo?: string
  attachments?: EmailAttachment[]
}

export async function sendEmail({ to, cc, subject, html, replyTo, attachments }: EmailOptions) {
  const { data, error } = await getResendClient().emails.send({
    from: FROM_EMAIL,
    to,
    cc: cc?.length ? cc : undefined,
    subject,
    html,
    replyTo,
    attachments: attachments?.map((att) => ({
      filename: att.filename,
      content: att.content,
      contentType: att.contentType,
    })),
  })

  if (error) {
    throw new Error(`Resend error: ${error.message}`)
  }

  return data
}

/**
 * Initialize S3 Client for Cloudflare R2
 */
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
 * Fetch a file from R2 storage as a Buffer
 */
export async function fetchR2FileAsBuffer(s3Key: string): Promise<Buffer> {
  const r2Client = getR2Client()
  const command = new GetObjectCommand({
    Bucket: process.env.R2_BUCKET_NAME!,
    Key: s3Key,
  })

  const response = await r2Client.send(command)

  if (!response.Body) {
    throw new Error(`No body returned for R2 key: ${s3Key}`)
  }

  const chunks: Uint8Array[] = []
  const stream = response.Body as AsyncIterable<Uint8Array>
  for await (const chunk of stream) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/**
 * Send affiliation completed email with attachments
 */
export async function sendAffiliationCompletedEmail({
  to,
  cc,
  subject,
  emailBody,
  hasAttachments,
  attachmentFiles,
}: {
  to: string
  cc?: string[]
  subject: string
  emailBody: string
  hasAttachments?: boolean
  attachmentFiles?: { fileName: string; s3Key: string; fileType: string }[]
}) {
  const html = await render(
    AffiliationCompletedEmail({
      emailBody,
      hasAttachments,
    })
  )

  let attachments: EmailAttachment[] | undefined
  if (attachmentFiles?.length) {
    attachments = await Promise.all(
      attachmentFiles.map(async (file) => ({
        filename: file.fileName,
        content: await fetchR2FileAsBuffer(file.s3Key),
        contentType: file.fileType,
      }))
    )
  }

  return { html, result: await sendEmail({ to, cc, subject, html, attachments }) }
}

export function generateContactEmailHtml({
  fullName,
  email,
  phone,
  subject,
  message,
}: {
  fullName: string
  email: string
  phone: string
  subject: string
  message: string
}) {
  // Everything here comes from a public form: escaped, so a visitor cannot plant links or markup
  // in an email that arrives from the company's own sender.
  const safe = {
    fullName: escapeHtml(fullName),
    email: escapeHtml(email),
    phone: escapeHtml(phone),
    subject: escapeHtml(subject),
    message: escapeHtml(message).replace(/\n/g, '<br>'),
  }
  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
        .container { max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background: #00A86B; color: white; padding: 20px; text-align: center; border-radius: 8px 8px 0 0; }
        .content { background: #f9f9f9; padding: 20px; border: 1px solid #ddd; }
        .field { margin-bottom: 15px; }
        .label { font-weight: bold; color: #555; }
        .value { margin-top: 5px; }
        .message-box { background: white; padding: 15px; border-radius: 5px; border-left: 4px solid #00A86B; }
        .footer { text-align: center; padding: 15px; color: #666; font-size: 12px; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h1 style="margin: 0;">Nuevo Mensaje de Contacto</h1>
        </div>
        <div class="content">
          <div class="field">
            <div class="label">Nombre:</div>
            <div class="value">${safe.fullName}</div>
          </div>
          <div class="field">
            <div class="label">Email:</div>
            <div class="value"><a href="mailto:${safe.email}">${safe.email}</a></div>
          </div>
          <div class="field">
            <div class="label">Teléfono:</div>
            <div class="value"><a href="tel:${safe.phone}">${safe.phone}</a></div>
          </div>
          <div class="field">
            <div class="label">Asunto:</div>
            <div class="value">${safe.subject}</div>
          </div>
          <div class="field">
            <div class="label">Mensaje:</div>
            <div class="message-box">${safe.message}</div>
          </div>
        </div>
        <div class="footer">
          Este mensaje fue enviado desde el formulario de contacto de administracionsegura.co
        </div>
      </div>
    </body>
    </html>
  `
}

/**
 * Send OTP email using React Email template.
 *
 * En DESARROLLO no manda nada: imprime el código en la consola del servidor.
 * Sin esto no se puede entrar en local — los usuarios del seed
 * (admin@admon.com) están en un dominio inventado, así que ese correo no le
 * llega a nadie. Además evita quemar cuota de Resend y evita generar rebotes
 * contra direcciones falsas, que castigan la reputación del dominio.
 *
 * El guard es `=== 'development'` a propósito, NO `!== 'production'`. Acá se
 * imprime un código de acceso en un log: si mañana aparece un entorno de
 * staging o de test con NODE_ENV sin setear, la diferencia entre las dos
 * formas es que una sigue mandando el mail y la otra escupe credenciales a
 * un log que nadie está mirando.
 */
export async function sendOtpEmail({
  to,
  code,
  expirationMinutes = 5,
}: {
  to: string
  code: string
  expirationMinutes?: number
}) {
  if (process.env.NODE_ENV === 'development') {
    console.log(
      `\n${'─'.repeat(54)}\n` +
        `🔑  OTP para ${to}: ${code}\n` +
        `    (modo desarrollo — el correo NO se envió, vence en ${expirationMinutes} min)\n` +
        `${'─'.repeat(54)}\n`
    )
    return { id: 'dev-console' }
  }

  const html = await render(OtpEmail({ code, expirationMinutes }))

  return sendEmail({
    to,
    subject: 'Tu codigo de acceso - Administracion Segura',
    html,
  })
}

/**
 * Alert that a sub-process was marked RETURNED (Devuelto). `path` is app-relative and is turned
 * into an absolute link with AUTH_URL, same base the email header uses.
 */
export async function sendSubProcessReturnedEmail({
  to,
  path,
  ...props
}: {
  to: string
  recipientName: string
  actorName: string
  reason: string
  subProcessLabel: string
  clientName: string
  affiliationNumber: string
  path: string
}) {
  const baseUrl = (process.env.AUTH_URL ?? 'https://administracionsegura.co').replace(/\/$/, '')
  const html = await render(SubProcessReturnedEmail({ ...props, url: `${baseUrl}${path}` }))

  return sendEmail({
    to,
    subject: `Sub-proceso devuelto: ${props.subProcessLabel} · ${props.clientName} (${props.affiliationNumber})`,
    html,
  })
}

/**
 * Send login success notification using React Email template
 */
export async function sendLoginSuccessEmail({
  to,
  userName,
  userEmail,
  loginTimestamp,
  ipAddress,
  userAgent,
}: {
  to: string
  userName: string
  userEmail: string
  loginTimestamp: Date
  ipAddress?: string
  userAgent?: string
}) {
  const html = await render(
    LoginSuccessEmail({
      userName,
      userEmail,
      loginTimestamp,
      ipAddress,
      userAgent,
    })
  )

  return sendEmail({
    to,
    subject: 'Inicio de sesion exitoso - Administracion Segura',
    html,
  })
}
