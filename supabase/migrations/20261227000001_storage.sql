-- Private bucket for payment screenshots. Files sit under <pg id>/<tenant id>/ and are only
-- reachable through short-lived links that pg-api makes for that PG's owner.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payment-screenshots', 'payment-screenshots', false, 3145728, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
