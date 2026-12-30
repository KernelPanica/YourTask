-- Update the starter caption only. Edited installation labels and option IDs stay intact.
UPDATE ticket_fields SET name='Требуется проверка'
WHERE id='field-test-required' AND key='test_required' AND name='Требуется тестирование'
  AND NOT EXISTS (SELECT 1 FROM ticket_fields WHERE name='Требуется проверка');
