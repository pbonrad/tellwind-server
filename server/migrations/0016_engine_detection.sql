-- Engine detection per boat (owner's decision): the engine is taken to run while a chosen
-- battery's voltage (e.g. the starter battery, charged only by the alternator) is above a
-- threshold. Off while engine_battery is NULL. Nothing is stored per track: the split into
-- sailed and motored is computed when tracks are read, so changing the setting applies at once.
ALTER TABLE boats
  ADD COLUMN engine_battery text,
  ADD COLUMN engine_threshold real,
  ADD CONSTRAINT boats_engine_detection CHECK (
    (engine_battery IS NULL AND engine_threshold IS NULL)
    OR (engine_battery ~ '^[^.]{1,64}$' AND engine_threshold > 0 AND engine_threshold < 100)
  );
