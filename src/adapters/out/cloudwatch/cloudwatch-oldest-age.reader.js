const { GetMetricStatisticsCommand } = require('@aws-sdk/client-cloudwatch');

// SQS publica ApproximateAgeOfOldestMessage solo como métrica de CloudWatch (no como atributo
// de GetQueueAttributes). Se usa GetMetricStatistics, que entra en las solicitudes de API de la
// capa gratuita de CloudWatch (GetMetricData no). La métrica llega con algunos minutos de
// retraso, por eso se pide una ventana de 15 minutos y se toma el punto más reciente.
const DEFAULT_LOOKBACK_SECONDS = 900;
const DEFAULT_PERIOD_SECONDS = 60;

const queueNameFromUrl = (queueUrl) => {
  const segments = new URL(queueUrl).pathname.split('/').filter(Boolean);
  return decodeURIComponent(segments[segments.length - 1]);
};

const createCloudWatchOldestAgeReader = ({
  cloudWatchClient,
  now = () => new Date(),
  lookbackSeconds = DEFAULT_LOOKBACK_SECONDS,
  periodSeconds = DEFAULT_PERIOD_SECONDS,
}) => {
  return async (queueUrl) => {
    const endTime = now();
    const response = await cloudWatchClient.send(
      new GetMetricStatisticsCommand({
        Namespace: 'AWS/SQS',
        MetricName: 'ApproximateAgeOfOldestMessage',
        Dimensions: [{ Name: 'QueueName', Value: queueNameFromUrl(queueUrl) }],
        StartTime: new Date(endTime.getTime() - lookbackSeconds * 1000),
        EndTime: endTime,
        Period: periodSeconds,
        Statistics: ['Maximum'],
      }),
    );

    const datapoints = (response?.Datapoints ?? []).filter(
      (point) => point?.Timestamp && Number.isFinite(point.Maximum),
    );
    if (datapoints.length === 0) {
      return null;
    }
    const latest = datapoints.reduce((current, point) =>
      new Date(point.Timestamp) > new Date(current.Timestamp) ? point : current,
    );
    return latest.Maximum;
  };
};

module.exports = { createCloudWatchOldestAgeReader, queueNameFromUrl };
