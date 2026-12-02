const {
  SQSClient,
  CreateQueueCommand,
  GetQueueAttributesCommand,
  SetQueueAttributesCommand,
} = require('@aws-sdk/client-sqs');
const { SNSClient, CreateTopicCommand } = require('@aws-sdk/client-sns');

const DEFAULT_REGION = 'us-east-1';
const DEFAULT_ENDPOINT = 'http://127.0.0.1:4566';
const DEFAULT_CREDENTIALS = { accessKeyId: 'test', secretAccessKey: 'test' };

const ensureQueue = async (sqs, name, attributes = {}) => {
  const res = await sqs.send(new CreateQueueCommand({ QueueName: name, Attributes: attributes }));
  return res.QueueUrl;
};

const getQueueArn = async (sqs, queueUrl) => {
  const res = await sqs.send(
    new GetQueueAttributesCommand({ QueueUrl: queueUrl, AttributeNames: ['QueueArn'] }),
  );
  return res.Attributes.QueueArn;
};

const ensureTopic = async (sns, name) => {
  const res = await sns.send(
    new CreateTopicCommand({
      Name: name,
      Attributes: {
        FifoTopic: 'true',
        ContentBasedDeduplication: 'true',
      },
    }),
  );
  return res.TopicArn;
};

const setupLocalStackResources = async ({
  region = process.env.AWS_REGION || DEFAULT_REGION,
  endpoint = process.env.AWS_ENDPOINT_URL || DEFAULT_ENDPOINT,
  maxReceiveCount = Number(process.env.SQS_MAX_RECEIVE_COUNT || 4),
  credentials = { ...DEFAULT_CREDENTIALS },
} = {}) => {
  const sqs = new SQSClient({ region, endpoint, credentials });
  const sns = new SNSClient({ region, endpoint, credentials });

  try {
    const dlqUrl = await ensureQueue(sqs, 'notifications_dlq.fifo', {
      FifoQueue: 'true',
      ContentBasedDeduplication: 'true',
    });
    const dlqArn = await getQueueArn(sqs, dlqUrl);

    const queueUrl = await ensureQueue(sqs, 'notifications_queue.fifo', {
      FifoQueue: 'true',
      ContentBasedDeduplication: 'true',
      VisibilityTimeout: '30',
    });

    await sqs.send(
      new SetQueueAttributesCommand({
        QueueUrl: queueUrl,
        Attributes: {
          RedrivePolicy: JSON.stringify({
            deadLetterTargetArn: dlqArn,
            maxReceiveCount,
          }),
        },
      }),
    );

    const topicArn = await ensureTopic(sns, 'fleetops_notification_events.fifo');

    return { region, endpoint, queueUrl, dlqUrl, topicArn };
  } finally {
    sqs.destroy();
    sns.destroy();
  }
};

const main = async () => {
  console.log('Creando recursos SQS/SNS en LocalStack...');

  const resources = await setupLocalStackResources();

  console.log('\n=== Recursos creados ===');
  console.log('BROKER_TYPE=sqs');
  console.log(`AWS_REGION=${resources.region}`);
  console.log(`AWS_ENDPOINT_URL=${resources.endpoint}`);
  console.log('AWS_ACCESS_KEY_ID=test');
  console.log('AWS_SECRET_ACCESS_KEY=test');
  console.log(`SQS_QUEUE_URL=${resources.queueUrl}`);
  console.log(`SQS_DLQ_URL=${resources.dlqUrl}`);
  console.log(`SNS_NOTIFICATION_TOPIC_ARN=${resources.topicArn}`);
  console.log('\nCopia estas variables a tu .env');
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { setupLocalStackResources, ensureQueue, getQueueArn, ensureTopic };
