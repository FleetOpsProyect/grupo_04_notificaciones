const { RecipientEmailSource } = require('../../../domain/enums');
const { EmailDeliveryError } = require('../../../domain/errors');

// Orígenes que no provienen del directorio ni de productores internos: el llamante eligió el
// destino. Solo se entregan si EMAIL_RECIPIENT_DOMAIN_ALLOWLIST autoriza su dominio.
const CALLER_CONTROLLED_SOURCES = new Set([RecipientEmailSource.MANUAL]);

const domainOf = (address) => {
  if (typeof address !== 'string') {
    return null;
  }
  const at = address.lastIndexOf('@');
  if (at <= 0 || at === address.length - 1) {
    return null;
  }
  return address
    .slice(at + 1)
    .trim()
    .toLowerCase();
};

const rejectRecipient = () =>
  new EmailDeliveryError('Destinatario no permitido por la política de correo', {
    transient: false,
    code: 'RECIPIENT_NOT_ALLOWED',
  });

/**
 * Defensa en profundidad del puerto de correo (STRIX-02/F6-01).
 * - Con allowlist: todo destino debe pertenecer a un dominio autorizado (coincidencia exacta).
 * - Sin allowlist: se rechazan los destinos elegidos por el llamante (origen MANUAL).
 * El rechazo es permanente para que el despacho marque la notificación FAILED sin reintentos.
 */
const createRecipientPolicyEmailSender = ({ sender, allowedDomains = [] }) => {
  const allowlist = new Set(
    allowedDomains.map((domain) => String(domain).trim().toLowerCase()).filter(Boolean),
  );

  const isAllowed = ({ to, recipientEmailSource }) => {
    if (allowlist.size > 0) {
      return allowlist.has(domainOf(to));
    }
    return !CALLER_CONTROLLED_SOURCES.has(recipientEmailSource);
  };

  return {
    async send(message) {
      if (!isAllowed(message)) {
        throw rejectRecipient();
      }
      return sender.send(message);
    },
  };
};

module.exports = { createRecipientPolicyEmailSender, CALLER_CONTROLLED_SOURCES };
