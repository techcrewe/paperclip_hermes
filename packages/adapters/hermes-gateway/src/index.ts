export const type = "hermes_gateway";
export const label = "Hermes Gateway";

export const models: { id: string; label: string }[] = [];

export const agentConfigurationDoc = `# hermes_gateway agent configuration

Adapter: hermes_gateway

Use when:
- You want Paperclip to invoke a Hermes agent running in a Docker container (hermes-workspace).
- The Hermes agent exposes its HTTP gateway on port 8642.

Don't use when:
- You are running Hermes locally via hermes_local (use that adapter instead).
- Your deployment does not allow outbound HTTP from the Paperclip server to the container.

Core fields:
- url (string, required): Base HTTP URL of the Hermes agent gateway (http://host:8642)
- apiToken (string, optional): Bearer token if API_SERVER_KEY is configured on the agent
- timeoutSec (number, optional): Run timeout in seconds (default 300)

Session routing fields:
- sessionKeyStrategy (string, optional): issue (default), fixed, or run
- sessionKey (string, optional): fixed session key when strategy=fixed (default paperclip)

Other fields:
- paperclipApiUrl (string, optional): Absolute Paperclip base URL advertised in wake text
- claimedApiKeyPath (string, optional): Path to the claimed API key JSON file on the agent machine (default ~/.hermes/workspace/paperclip-claimed-api-key.json)
`;
