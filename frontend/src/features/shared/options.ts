'use client';

import { useQuery } from '@tanstack/react-query';
import type { DeviceDto, GatewayDto, PlantDto, TagDto } from '@industrix/contracts';
import type { SelectOption } from '@/components/ui/select';
import { api } from '@/lib/api';
import { qk } from '@/lib/query-keys';

/** Option lists for filters and forms (first 100 / 500 entries, enough for the MVP scale). */
export function usePlantOptions(activeOnly = false, enabled = true) {
  const params = { pageSize: 100, sortBy: 'name', isActive: activeOnly ? 'true' : undefined };
  const q = useQuery({ queryKey: qk.plants.list(params), queryFn: ({ signal }) => api.list<PlantDto>('/plants', params, signal), enabled });
  return { ...q, options: (q.data?.data ?? []).map<SelectOption>((p) => ({ value: p.id, label: `${p.name} (${p.code})` })), plants: q.data?.data ?? [] };
}

export function useGatewayOptions(plantId?: string, enabled = true) {
  const params = { pageSize: 100, sortBy: 'code', plantId };
  const q = useQuery({ queryKey: qk.gateways.list(params), queryFn: ({ signal }) => api.list<GatewayDto>('/gateways', params, signal), enabled });
  return { ...q, options: (q.data?.data ?? []).map<SelectOption>((g) => ({ value: g.id, label: `${g.code} — ${g.name}` })) };
}

export function useDeviceOptions(filter: { plantId?: string; gatewayId?: string }, enabled = true) {
  const params = { pageSize: 100, sortBy: 'code', ...filter };
  const q = useQuery({ queryKey: qk.devices.list(params), queryFn: ({ signal }) => api.list<DeviceDto>('/devices', params, signal), enabled });
  return { ...q, devices: q.data?.data ?? [], options: (q.data?.data ?? []).map<SelectOption>((d) => ({ value: d.id, label: `${d.code} — ${d.name}` })) };
}

export function useTagOptions(filter: { plantId?: string; deviceId?: string }, enabled = true) {
  const params = { pageSize: 500, sortBy: 'key', isActive: 'true', ...filter };
  const q = useQuery({ queryKey: qk.tags.list(params), queryFn: ({ signal }) => api.list<TagDto>('/tags', params, signal), enabled });
  return { ...q, tags: q.data?.data ?? [] };
}
