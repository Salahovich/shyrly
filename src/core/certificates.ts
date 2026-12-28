import { randomUUID, webcrypto, X509Certificate as NodeCertificate } from 'node:crypto'
import { join } from 'node:path'
import { createSecureContext, type SecureContext } from 'node:tls'
import * as x509 from '@peculiar/x509'
import { JsonFile } from './store'

const DAY_MS = 86_400_000
/** iPhones refuse certificates that are valid for more than 825 days. */
const VALID_DAYS = 800
const RENEW_BEFORE_DAYS = 30
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }

interface NetworkCertificate {
  /** First three parts of the addresses it covers, such as "192.168.1". */
  network: string
  /** What a phone installs. PEM. */
  authority: string
  /** What the server shows. PEM. */
  cert: string
  key: string
  expiresAt: number
}

export interface AuthorityInfo {
  der: Buffer
  fingerprint: string
  network: string
  expiresAt: number
}

const networkOf = (address: string): string => address.split('.').slice(0, 3).join('.')

/**
 * Certificates that let a phone's browser recognize this computer.
 *
 * A phone only accepts a certificate authority, and an authority could vouch
 * for any website. So each one signs a single certificate, limited to the
 * addresses of one home network, and its key is never written down. After that
 * nobody can use the authority again, not even someone who steals this file.
 */
export class PhoneCertificates {
  private readonly file: JsonFile<NetworkCertificate[]>
  private readonly contexts = new Map<string, SecureContext>()

  constructor(dataDir: string) {
    this.file = new JsonFile<NetworkCertificate[]>(join(dataDir, 'phone-certificates.json'), [])
  }

  /** Makes a certificate for the network of this address unless there is a good one. */
  async ensure(address: string, computerName: string): Promise<void> {
    const network = networkOf(address)
    const current = this.find(address)
    if (current && current.expiresAt > Date.now() + RENEW_BEFORE_DAYS * DAY_MS) return
    const created = await createNetworkCertificate(network, computerName)
    this.file.value = [...this.file.value.filter((entry) => entry.network !== network), created]
    this.contexts.delete(network)
    this.file.flush()
  }

  authorityFor(address: string): AuthorityInfo | undefined {
    const entry = this.find(address)
    if (!entry) return undefined
    const { raw, fingerprint256 } = new NodeCertificate(entry.authority)
    return { der: raw, fingerprint: fingerprint256, network: entry.network, expiresAt: entry.expiresAt }
  }

  contextFor(address: string): SecureContext | undefined {
    const entry = this.find(address)
    if (!entry) return undefined
    let context = this.contexts.get(entry.network)
    if (!context) {
      context = createSecureContext({ key: entry.key, cert: entry.cert, minVersion: 'TLSv1.2' })
      this.contexts.set(entry.network, context)
    }
    return context
  }

  private find(address: string): NetworkCertificate | undefined {
    return this.file.value.find((entry) => entry.network === networkOf(address))
  }
}

async function createNetworkCertificate(
  network: string,
  computerName: string,
): Promise<NetworkCertificate> {
  const crypto = webcrypto as unknown as Crypto
  const newKeys = (extractable: boolean) =>
    crypto.subtle.generateKey(ALGORITHM, extractable, ['sign', 'verify'])
  // Not extractable and never stored: it is gone when this function returns.
  const authorityKeys = await newKeys(false)
  const keys = await newKeys(true)
  const notBefore = new Date(Date.now() - DAY_MS)
  const notAfter = new Date(Date.now() + VALID_DAYS * DAY_MS)
  // The unique part keeps a renewed authority apart from the one it replaces.
  const authorityName: x509.JsonName = [{ CN: [`Shyrly on ${computerName}`] }, { OU: [randomUUID() as string] }]

  const authority = await x509.X509CertificateGenerator.createSelfSigned(
    {
      name: authorityName,
      notBefore,
      notAfter,
      signingAlgorithm: ALGORITHM,
      keys: authorityKeys,
      extensions: [
        new x509.BasicConstraintsExtension(true, 0, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign, true),
        await x509.SubjectKeyIdentifierExtension.create(authorityKeys.publicKey, false, crypto),
      ],
    },
    crypto,
  )
  const certificate = await x509.X509CertificateGenerator.create(
    {
      subject: [{ CN: [computerName] }],
      issuer: authority.subjectName,
      notBefore,
      notAfter,
      signingAlgorithm: ALGORITHM,
      publicKey: keys.publicKey,
      signingKey: authorityKeys.privateKey,
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
        // The whole network, because routers hand out a new address now and then.
        new x509.SubjectAlternativeNameExtension(
          Array.from({ length: 254 }, (_, index) => ({ type: 'ip' as const, value: `${network}.${index + 1}` })),
        ),
        await x509.AuthorityKeyIdentifierExtension.create(authorityKeys.publicKey, false, crypto),
        await x509.SubjectKeyIdentifierExtension.create(keys.publicKey, false, crypto),
      ],
    },
    crypto,
  )
  const key = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64')
  return {
    network,
    authority: authority.toString('pem'),
    cert: certificate.toString('pem'),
    key: `-----BEGIN PRIVATE KEY-----\n${key.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`,
    expiresAt: notAfter.getTime(),
  }
}
