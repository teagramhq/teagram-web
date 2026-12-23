/** Unlike `Promise.all`, rejects only once every promise has settled, and with everything that has failed */
export default async function settleAll(promises: unknown[]) {
  const errors: unknown[] = [];
  await Promise.all(promises.map(async(promise) => {
    try {
      await promise;
    } catch(error) {
      errors.push(error);
    }
  }));

  if(errors.length > 1) throw new AggregateError(errors, errors.map((error) => (error as Error)?.message).join('; '));
  if(errors.length) throw errors[0];
}
