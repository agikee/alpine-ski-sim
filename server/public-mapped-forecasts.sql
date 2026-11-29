-- The private archive owns history. This is the bounded, rebuildable CDN origin.
CREATE TABLE IF NOT EXISTS public_mapped_forecasts (
  resort text NOT NULL CHECK (resort IN ('epic-bruson-ch', 'ikon-grouse-mountain')),
  slot smallint NOT NULL CHECK (slot BETWEEN 0 AND 47),
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{24}$'),
  fetched_at bigint NOT NULL CHECK (fetched_at > 0),
  payload bytea NOT NULL CHECK (octet_length(payload) BETWEEN 1 AND 131072),
  PRIMARY KEY (resort, slot),
  UNIQUE (resort, revision),
  UNIQUE (resort, fetched_at)
);
GRANT SELECT ON public_mapped_forecasts TO alpine_heavenly_beta;
