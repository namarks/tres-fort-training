package com.nmarkspdx.tresfort.recorder

import android.annotation.SuppressLint
import android.bluetooth.*
import android.content.Context
import android.os.Build
import java.util.UUID

/** Only subscribes to the member-selected device's standard heart rate service. */
@SuppressLint("MissingPermission") // The visible screen requests Bluetooth consent before handing over a strap.
internal class HeartStrap(private val context: Context, private val onBpm: (Int) -> Unit) : AutoCloseable {
    private var connection: BluetoothGatt? = null
    private val callback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
            if (status == BluetoothGatt.GATT_SUCCESS && newState == BluetoothProfile.STATE_CONNECTED) {
                runCatching { gatt.discoverServices() }
            }
        }
        override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
            if (status != BluetoothGatt.GATT_SUCCESS) return
            val c = gatt.getService(serviceUuid)?.getCharacteristic(measurementUuid) ?: return
            val desc = c.getDescriptor(cccdUuid) ?: return
            runCatching {
                if (!gatt.setCharacteristicNotification(c, true)) return
                if (Build.VERSION.SDK_INT >= 33) gatt.writeDescriptor(desc, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
                else {
                    @Suppress("DEPRECATION")
                    desc.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                    @Suppress("DEPRECATION")
                    gatt.writeDescriptor(desc)
                }
            }
        }
        @Deprecated("Legacy callback on API 28-32")
        override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
            @Suppress("DEPRECATION") val payload = characteristic.value ?: return
            received(characteristic, payload)
        }
        override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
            received(characteristic, value)
        }
        private fun received(c: BluetoothGattCharacteristic, value: ByteArray) {
            if (c.uuid == measurementUuid) decode(value)?.let(onBpm)
        }
    }
    fun connect(address: String) {
        val adapter = context.getSystemService(BluetoothManager::class.java)?.adapter ?: return
        connection = adapter.getRemoteDevice(address).connectGatt(context, true, callback, BluetoothDevice.TRANSPORT_LE)
    }
    override fun close() {
        connection?.let { g -> runCatching { g.disconnect() }; runCatching { g.close() } }; connection = null
    }
    companion object {
        val serviceUuid: UUID = UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb")
        private val measurementUuid = UUID.fromString("00002a37-0000-1000-8000-00805f9b34fb")
        private val cccdUuid = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
        internal fun decode(bytes: ByteArray): Int? {
            if (bytes.size < 2) return null
            val flags = bytes[0].toInt() and 255
            if (flags and 0x06 == 0x04) return null // sensor contact supported but absent
            var bpm = bytes[1].toInt() and 255
            if (flags and 1 != 0) {
                if (bytes.size < 3) return null
                bpm += (bytes[2].toInt() and 255) shl 8
            }
            return bpm.takeIf { it in 20..250 }
        }
    }
}
