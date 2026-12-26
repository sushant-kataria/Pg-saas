-- Private bucket for tenants' photos and ID scans. Files sit under <pg id>/ and are only reachable
-- through short-lived links that pg-api makes. The tenants table keeps just "file:<path>".
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tenant-files', 'tenant-files', false, 8388608,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;
