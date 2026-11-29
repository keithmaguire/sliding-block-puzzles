// Ordinary fetch: the service worker alone owns offline resource caching.
export async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`${url}: ${response.status}`)
  }
  return response.json() as Promise<T>
}
