INSERT INTO public.sso_providers (org_id, domain, status, dns_verification_token, metadata_url, metadata_xml, attribute_mapping)
VALUES (:orgId, :domain, 'pending_verification', :dnsVerificationToken, :metadataUrl::nullable(text), :metadataXml::nullable(text), :attributeMapping::nullable(jsonb))
RETURNING *
