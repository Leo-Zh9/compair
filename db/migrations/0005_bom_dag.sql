-- BOM roll-up over the definition DAG without expanding occurrence paths.
-- compair_bom walks every root-to-node path, so a sub-assembly used n times is
-- walked n times; this one visits each placement edge once, in topological
-- order, multiplying quantities as it goes (Kahn's algorithm, one level per loop).
CREATE FUNCTION compair_bom_dag(rev bigint)
RETURNS TABLE (version_id bigint, part_id bigint, name text, kind text, quantity bigint)
LANGUAGE plpgsql AS $$
DECLARE
  root bigint;
  moved int;
BEGIN
  SELECT r.root_version_id INTO root FROM revisions r WHERE r.id = rev;
  CREATE TEMP TABLE _edges ON COMMIT DROP AS
    SELECT ci.parent_version_id AS p, ci.child_version_id AS c, count(*)::bigint AS n
    FROM component_instances ci WHERE ci.revision_id = rev
    GROUP BY 1, 2;
  CREATE TEMP TABLE _node ON COMMIT DROP AS
    SELECT v, 0::bigint AS qty, (SELECT count(*) FROM _edges e WHERE e.c = v)::int AS waiting, false AS done
    FROM (SELECT p AS v FROM _edges UNION SELECT c FROM _edges UNION SELECT root) s;
  ALTER TABLE _node ADD PRIMARY KEY (v);
  UPDATE _node SET qty = 1 WHERE v = root;
  LOOP
    -- frontier: nodes whose parents are all accounted for
    CREATE TEMP TABLE _f ON COMMIT DROP AS SELECT v, qty FROM _node WHERE waiting = 0 AND NOT done;
    GET DIAGNOSTICS moved = ROW_COUNT;
    EXIT WHEN moved = 0;
    UPDATE _node SET done = true FROM _f WHERE _node.v = _f.v;
    UPDATE _node SET qty = _node.qty + a.add, waiting = _node.waiting - a.edges
    FROM (SELECT e.c, sum(_f.qty * e.n) AS add, count(*)::int AS edges
          FROM _f JOIN _edges e ON e.p = _f.v GROUP BY e.c) a
    WHERE _node.v = a.c;
    DROP TABLE _f;
  END LOOP;
  IF EXISTS (SELECT 1 FROM _node WHERE NOT done) THEN
    RAISE EXCEPTION 'cycle in revision %', rev;
  END IF;
  RETURN QUERY
    SELECT pv.id, pv.part_id, pv.name, pv.kind, n.qty
    FROM _node n JOIN part_versions pv ON pv.id = n.v
    WHERE n.v <> root AND n.qty > 0;
  DROP TABLE _edges;
  DROP TABLE _node;
END $$;
