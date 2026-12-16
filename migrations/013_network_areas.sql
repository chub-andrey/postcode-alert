-- Approximate areas of the electricity network operators (NESO "GIS Boundaries for GB
-- DNO Licence Areas"), to tell whether we cover a postcode's power cuts.
-- Filled from data/network-areas.geojson by loadNetworkAreas.
CREATE TABLE network_areas (
  operator text NOT NULL,
  area text NOT NULL,
  geometry geography NOT NULL
);
CREATE INDEX network_areas_geometry_idx ON network_areas USING gist (geometry);
