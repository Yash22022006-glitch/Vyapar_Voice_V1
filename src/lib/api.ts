let activeUserId = '';
let activeWorkspaceId = '';
let activeMemberId = '';

export function setApiContext(workspaceId: string, memberId: string, userId = '') {
  activeWorkspaceId = workspaceId;
  activeMemberId = memberId;
  if (userId !== undefined) {
    activeUserId = userId;
  }
}

export function getApiHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  if (activeUserId) {
    headers.set('x-user-id', activeUserId);
  }
  if (activeWorkspaceId) {
    headers.set('x-workspace-id', activeWorkspaceId);
  }
  if (activeMemberId) {
    headers.set('x-member-id', activeMemberId);
  }
  return headers;
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = getApiHeaders(init?.headers);
  return fetch(input, { ...init, headers });
}
