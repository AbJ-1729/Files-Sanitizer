import test from 'node:test'
import assert from 'node:assert/strict'
import { allowFileDrag, fileFromDrop } from '../src/drop-file.js'

test('drag keeps the browser from opening the file and drop reads dataTransfer', () => {
  let prevented = 0
  const file = { name: 'notes.pdf' }
  const drag = {
    preventDefault() { prevented += 1 },
    dataTransfer: { dropEffect: 'none' },
  }
  allowFileDrag(drag)
  assert.equal(prevented, 1)
  assert.equal(drag.dataTransfer.dropEffect, 'copy')

  const dropped = {
    preventDefault() { prevented += 1 },
    dataTransfer: { files: [file], items: [] },
  }
  assert.equal(fileFromDrop(dropped), file)
  assert.equal(prevented, 2)

  const fromItems = {
    preventDefault() {},
    dataTransfer: {
      files: [],
      items: [{ kind: 'file', getAsFile: () => file }],
    },
  }
  assert.equal(fileFromDrop(fromItems), file)
})
