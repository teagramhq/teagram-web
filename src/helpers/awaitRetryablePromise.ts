export default async function awaitRetryablePromise<T>(
  getPromise: () => Promise<T> | undefined,
  setPromise: (promise: Promise<T> | undefined) => void,
  load: () => Promise<T>
) {
  let promise = getPromise();
  if(!promise) {
    promise = load();
    setPromise(promise);
  }

  try {
    return await promise;
  } catch(error) {
    if(getPromise() === promise) setPromise(undefined);
    throw error;
  }
}
