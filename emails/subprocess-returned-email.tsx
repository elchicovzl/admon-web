import { Button, Section, Text } from '@react-email/components'
import { EmailLayout } from './_components/email-layout'
import { EmailHeader } from './_components/email-header'
import { EmailFooter } from './_components/email-footer'

export interface SubProcessReturnedEmailProps {
  recipientName: string
  actorName: string
  reason: string
  subProcessLabel: string
  clientName: string
  affiliationNumber: string
  url: string
}

export function SubProcessReturnedEmail({
  recipientName,
  actorName,
  reason,
  subProcessLabel,
  clientName,
  affiliationNumber,
  url,
}: SubProcessReturnedEmailProps) {
  return (
    <EmailLayout previewText={`Sub-proceso ${subProcessLabel} devuelto · ${clientName}`}>
      <EmailHeader title="Sub-proceso devuelto" subtitle={`${affiliationNumber} · ${clientName}`} />

      <Section style={contentStyle}>
        <Text style={bodyStyle}>Hola {recipientName},</Text>
        <Text style={bodyStyle}>
          {actorName} marcó como <strong>Devuelto</strong> el sub-proceso <strong>{subProcessLabel}</strong> del
          proceso {affiliationNumber} ({clientName}).
        </Text>

        <Section style={reasonBoxStyle}>
          <Text style={reasonLabelStyle}>Motivo</Text>
          <Text style={reasonTextStyle}>{reason}</Text>
        </Section>

        <Section style={buttonWrapStyle}>
          <Button href={url} style={buttonStyle}>
            Ver sub-proceso
          </Button>
        </Section>
      </Section>

      <EmailFooter />
    </EmailLayout>
  )
}

export default SubProcessReturnedEmail

const contentStyle = {
  padding: '40px 30px',
}

const bodyStyle = {
  fontFamily: "'Inter', Arial, sans-serif",
  fontSize: '14px',
  color: '#333',
  lineHeight: '1.6',
}

const reasonBoxStyle = {
  margin: '20px 0',
  padding: '15px 20px',
  backgroundColor: '#fef2f2',
  borderRadius: '8px',
  borderLeft: '5px solid #dc2626',
}

const reasonLabelStyle = {
  fontFamily: "'Inter', Arial, sans-serif",
  fontSize: '12px',
  fontWeight: 600,
  color: '#991b1b',
  margin: '0 0 4px',
  textTransform: 'uppercase' as const,
}

const reasonTextStyle = {
  fontFamily: "'Inter', Arial, sans-serif",
  fontSize: '14px',
  color: '#7f1d1d',
  lineHeight: '1.5',
  margin: '0',
  whiteSpace: 'pre-wrap' as const,
}

const buttonWrapStyle = {
  textAlign: 'center' as const,
  marginTop: '10px',
}

const buttonStyle = {
  backgroundColor: '#012A61',
  color: '#ffffff',
  fontFamily: "'Inter', Arial, sans-serif",
  fontSize: '14px',
  fontWeight: 600,
  padding: '12px 24px',
  borderRadius: '6px',
  textDecoration: 'none',
}
