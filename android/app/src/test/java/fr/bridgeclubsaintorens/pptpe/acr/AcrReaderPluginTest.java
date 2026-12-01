package fr.bridgeclubsaintorens.pptpe.acr;

import org.junit.Test;

import javax.smartcardio.CardException;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

public class AcrReaderPluginTest {
    @Test
    public void parsesBatteryResponse() throws CardException {
        assertEquals(90, AcrReaderPlugin.parseBatteryLevel(new byte[]{(byte) 0xE1, 0, 0, 0, 1, 90}));
        assertEquals(0, AcrReaderPlugin.parseBatteryLevel(new byte[]{(byte) 0xE1, 0, 0, 0, 1, 0}));
    }

    @Test
    public void rejectsInvalidBatteryResponses() {
        byte[][] responses = {
                null,
                {(byte) 0xE1, 0, 0, 0, 1},
                {(byte) 0xE1, 0, 0, 0, 1, 101},
                {(byte) 0xE1, 0, 0, 0, 2, 50},
        };
        for (byte[] response : responses) {
            try {
                AcrReaderPlugin.parseBatteryLevel(response);
                fail("Invalid battery response accepted");
            } catch (CardException expected) {
                assertEquals("Réponse de batterie invalide.", expected.getMessage());
            }
        }
    }
}
