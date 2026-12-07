const {
  createCloudWatchOldestAgeReader,
  queueNameFromUrl,
} = require('../../src/adapters/out/cloudwatch/cloudwatch-oldest-age.reader');

const QUEUE_URL = 'https://sqs.us-east-2.amazonaws.com/000000000000/notifications_queue';

describe('edad del mensaje más antiguo desde CloudWatch', () => {
  test('obtiene el nombre de la cola desde su URL', () => {
    expect(queueNameFromUrl(QUEUE_URL)).toBe('notifications_queue');
    expect(queueNameFromUrl('http://127.0.0.1:4566/000000000000/notifications_dlq')).toBe(
      'notifications_dlq',
    );
  });

  test('consulta AWS/SQS ApproximateAgeOfOldestMessage con GetMetricStatistics', async () => {
    const send = jest.fn().mockResolvedValue({ Datapoints: [] });
    const now = new Date('2026-12-07T10:00:00Z');
    const read = createCloudWatchOldestAgeReader({
      cloudWatchClient: { send },
      now: () => now,
    });

    await read(QUEUE_URL);

    expect(send).toHaveBeenCalledTimes(1);
    const [command] = send.mock.calls[0];
    expect(command.constructor.name).toBe('GetMetricStatisticsCommand');
    expect(command.input).toEqual({
      Namespace: 'AWS/SQS',
      MetricName: 'ApproximateAgeOfOldestMessage',
      Dimensions: [{ Name: 'QueueName', Value: 'notifications_queue' }],
      StartTime: new Date('2026-12-07T09:45:00Z'),
      EndTime: now,
      Period: 60,
      Statistics: ['Maximum'],
    });
  });

  test('devuelve el máximo del datapoint más reciente', async () => {
    const send = jest.fn().mockResolvedValue({
      Datapoints: [
        { Timestamp: new Date('2026-12-07T09:57:00Z'), Maximum: 300 },
        { Timestamp: new Date('2026-12-07T09:59:00Z'), Maximum: 12 },
        { Timestamp: new Date('2026-12-07T09:58:00Z'), Maximum: 600 },
      ],
    });
    const read = createCloudWatchOldestAgeReader({ cloudWatchClient: { send } });

    await expect(read(QUEUE_URL)).resolves.toBe(12);
  });

  test('devuelve null si CloudWatch no tiene datapoints válidos', async () => {
    const send = jest.fn().mockResolvedValue({
      Datapoints: [{ Timestamp: new Date('2026-12-07T09:59:00Z') }],
    });
    const read = createCloudWatchOldestAgeReader({ cloudWatchClient: { send } });

    await expect(read(QUEUE_URL)).resolves.toBeNull();
    send.mockResolvedValue({});
    await expect(read(QUEUE_URL)).resolves.toBeNull();
  });

  test('propaga el error de CloudWatch para que el refresco conserve el último valor', async () => {
    const send = jest.fn().mockRejectedValue(new Error('AccessDenied'));
    const read = createCloudWatchOldestAgeReader({ cloudWatchClient: { send } });

    await expect(read(QUEUE_URL)).rejects.toThrow('AccessDenied');
  });
});
