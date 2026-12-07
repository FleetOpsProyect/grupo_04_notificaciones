const { CloudWatchClient } = require('@aws-sdk/client-cloudwatch');

const createCloudWatchClient = (config = {}) => {
  const clientConfig = {
    region: config.region || process.env.AWS_REGION || 'us-east-1',
  };

  if (config.endpoint) {
    clientConfig.endpoint = config.endpoint;
  }

  if (config.credentials) {
    clientConfig.credentials = {
      accessKeyId: config.credentials.accessKeyId,
      secretAccessKey: config.credentials.secretAccessKey,
      ...(config.credentials.sessionToken ? { sessionToken: config.credentials.sessionToken } : {}),
    };
  }

  return new CloudWatchClient(clientConfig);
};

module.exports = { createCloudWatchClient };
