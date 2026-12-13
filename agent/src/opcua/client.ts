import type { OpcUaConfig } from '@industrix/contracts';
import type { UserIdentityInfoUserName } from 'node-opcua-client';
import type { Logger } from '../logger.js';
import { AgentError, errorMessage, mapSocketError, withTimeout } from '../errors.js';
import type { OpcUaConnector, OpcUaNodeValue, OpcUaSession } from './types.js';

/** OPC UA user/security failures, recognised by the status names node-opcua puts in its error messages. */
export function mapOpcUaError(error: unknown, endpoint: string): AgentError {
  if (error instanceof AgentError) return error;
  const message = errorMessage(error);
  if (/BadIdentityTokenRejected|BadIdentityTokenInvalid|BadUserAccessDenied|BadUserSignatureInvalid|BadLicense/i.test(message)) {
    return new AgentError('OPCUA_AUTH_FAILED', `OPC UA server rejected the credentials: ${message}`, { cause: error });
  }
  if (/BadSecurityPolicyRejected|BadSecurityModeRejected|BadSecurityChecksFailed|BadCertificate|Cannot find an Endpoint|no.*endpoint.*(match|found)|SecurityPolicy/i.test(message)) {
    return new AgentError('OPCUA_SECURITY_MISMATCH', `Server does not offer the requested security: ${message}`, { cause: error });
  }
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EAI_AGAIN/.test(message)) return mapSocketError(error, endpoint);
  return new AgentError('OPCUA_HANDSHAKE_FAILED', `OPC UA connection failed: ${message}`, { cause: error });
}

/**
 * Real connector on node-opcua-client. The library is loaded on first use so that Modbus-only devices never pay
 * for it. Only `read` is ever called on the session (no write, no method call).
 */
export function createNodeOpcUaConnector(logger: Logger): OpcUaConnector {
  const attempt = async (what: string, task: () => Promise<void>): Promise<void> => {
    try {
      await task();
    } catch (error) {
      logger.debug({ err: errorMessage(error) }, `OPC UA ${what} failed during cleanup`);
    }
  };
  return {
  async connect(config: OpcUaConfig, password: string | undefined): Promise<OpcUaSession> {
    const lib = await import('node-opcua-client');
    // node-opcua prints to the console by default; keep the agent's output structured.
    lib.setWarningLogger((...args: unknown[]) => logger.debug({ source: 'node-opcua' }, args.map(String).join(' ').slice(0, 300)));
    lib.setErrorLogger((...args: unknown[]) => logger.warn({ source: 'node-opcua' }, args.map(String).join(' ').slice(0, 300)));
    lib.setDebugLogger((...args: unknown[]) => logger.trace({ source: 'node-opcua' }, args.map(String).join(' ').slice(0, 300)));
    if (config.authentication === 'username' && !password) {
      throw new AgentError('OPCUA_AUTH_FAILED', 'The device uses username authentication but INDUSTRIX_OPCUA_PASSWORD is not set on the agent');
    }
    const client = lib.OPCUAClient.create({
      applicationName: 'INDUSTRIX Agent',
      securityMode: lib.MessageSecurityMode[config.securityMode],
      securityPolicy: lib.SecurityPolicy[config.securityPolicy],
      endpointMustExist: false,
      connectionStrategy: { maxRetry: 0, initialDelay: 200, maxDelay: 1000 },
      keepSessionAlive: true,
      requestedSessionTimeout: 60_000,
    });
    const timeout = (what: string) => () => new AgentError('TCP_TIMEOUT', `OPC UA ${what} did not complete within ${config.timeoutMs} ms`);
    try {
      await withTimeout(client.connect(config.endpointUrl), config.timeoutMs, timeout('connect'));
    } catch (error) {
      await attempt('disconnect', () => client.disconnect());
      throw mapOpcUaError(error, config.endpointUrl);
    }
    let session;
    try {
      const identity: UserIdentityInfoUserName | undefined =
        config.authentication === 'username' && config.username !== undefined && password !== undefined
          ? { type: lib.UserTokenType.UserName, userName: config.username, password }
          : undefined;
      session = await withTimeout(identity ? client.createSession(identity) : client.createSession(), config.timeoutMs, timeout('session creation'));
    } catch (error) {
      await attempt('disconnect', () => client.disconnect());
      throw mapOpcUaError(error, config.endpointUrl);
    }
    return {
      async read(nodeIds) {
        let values;
        try {
          values = await withTimeout(
            session.read(nodeIds.map((nodeId) => ({ nodeId, attributeId: lib.AttributeIds.Value }))),
            config.timeoutMs,
            timeout('read'),
          );
        } catch (error) {
          throw mapOpcUaError(error, config.endpointUrl);
        }
        return values.map((dv): OpcUaNodeValue => (dv.statusCode.isGood() ? { ok: true, value: dv.value.value } : { ok: false, status: dv.statusCode.name }));
      },
      async close() {
        await attempt('session close', () => session.close().then(() => undefined));
        await attempt('disconnect', () => client.disconnect());
      },
    };
  },
  };
}
